const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const qrcodeImagen = require('qrcode');
const pino = require('pino');
const http = require('http');
const { interpretarMensaje, responderLibre, preguntarBiblioteca } = require('./ia');
const { obtenerCategorias, agregarMovimiento, guardarCambiosCategorias, agregarHistorial, obtenerHistorialReciente } = require('./sheets');
const { subirLibroDrive, agregarLibro, obtenerLibros } = require('./biblioteca');
const { procesarLibroParaBusqueda, buscarTrozosRelevantes } = require('./rag');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

// Guarda el QR más reciente para poder mostrarlo como imagen en el navegador
let ultimoQR = null;

// Servidor HTTP: además de confirmar que el bot está vivo, muestra el QR como
// imagen real cuando hace falta vincular WhatsApp (más confiable que verlo en logs)
const PUERTO = process.env.PORT || 3000;
http.createServer(async (req, res) => {
  if (ultimoQR) {
    const imagenQR = await qrcodeImagen.toDataURL(ultimoQR);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`
      <html>
        <head><meta charset="utf-8" /></head>
        <body style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;">
          <h2>Escanea este código con WhatsApp</h2>
          <img src="${imagenQR}" width="300" height="300" />
          <p>Ajustes → Dispositivos vinculados → Vincular un dispositivo</p>
        </body>
      </html>
    `);
  } else {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bot de finanzas activo ✅ (sin QR pendiente)');
  }
}).listen(PUERTO, () => {
  console.log(`🌐 Servidor HTTP escuchando en el puerto ${PUERTO}`);
});

// Lista blanca de chats permitidos (agrega los números que quieras autorizar)
const CHATS_PERMITIDOS = [
  '107662230483155@lid',
  '260558586695900@lid',
];

// Historial de conversación: se guarda de forma PERMANENTE en la pestaña
// "Historial" de tu Google Sheet, así que sobrevive aunque Render reinicie el servicio.
async function agregarAlHistorial(rol, texto) {
  try {
    await agregarHistorial(rol, texto);
  } catch (error) {
    console.error('No se pudo guardar en el historial:', error);
  }
}

// Envía un mensaje a todos los chats permitidos
async function notificarATodos(sock, texto) {
  for (const chat of CHATS_PERMITIDOS) {
    await sock.sendMessage(chat, { text: texto });
  }
}

async function procesarMensaje(sock, remitente, texto) {
  await agregarAlHistorial('Usuario', texto);

  // Trae las categorías actuales de la hoja (nombre y porcentaje)
  const filasCategorias = await obtenerCategorias();
  const nombresCategorias = filasCategorias.map(f => f.get('Categoria'));

  const resultado = await interpretarMensaje(texto, nombresCategorias);

  if (resultado.tipo === 'chat') {
    const historialReciente = await obtenerHistorialReciente(12);
    const respuestaLibre = await responderLibre(texto, 3, historialReciente);
    await agregarAlHistorial('Bot', respuestaLibre);
    await sock.sendMessage(remitente, { text: respuestaLibre });
    return;
  }

  if (resultado.tipo === 'desconocido') {
    await sock.sendMessage(remitente, {
      text: 'No entendí ese mensaje. Puedes decirme algo como "recibí 5000 de salario" o "gasté 200 en camisetas".'
    });
    return;
  }

  const fecha = new Date().toISOString().split('T')[0];

  if (resultado.tipo === 'ingreso') {
    // Suma lo que ya tenías acumulado en todas las categorías (antes de este ingreso)
    const totalPrevio = filasCategorias.reduce((suma, fila) => suma + (parseFloat(fila.get('Presupuesto')) || 0), 0);

    // El nuevo total acumulado es lo que ya tenías más el ingreso recién recibido
    const totalAcumulado = totalPrevio + resultado.monto;

    // Recalcula el presupuesto de cada categoría sobre el TOTAL acumulado (no solo sobre el ingreso nuevo)
    let respuesta = `💰 Ingreso registrado: $${resultado.monto}\n${resultado.comentario ? resultado.comentario + '\n' : ''}\nReparto sobre el total acumulado ($${totalAcumulado.toFixed(2)}):\n`;

    for (const fila of filasCategorias) {
      const porcentaje = parseFloat(fila.get('Porcentaje'));
      const nuevoPresupuesto = totalAcumulado * porcentaje / 100;
      respuesta += `• ${fila.get('Categoria')}: ${porcentaje}% = $${nuevoPresupuesto.toFixed(2)}\n`;

      // Solo modifica los valores en memoria; el guardado real se hace una sola vez, más abajo
      fila.set('Presupuesto', nuevoPresupuesto);
      const gastado = parseFloat(fila.get('Gastado')) || 0;
      fila.set('Restante', nuevoPresupuesto - gastado);
    }

    respuesta += `\n📊 Total acumulado entre todas las categorías: $${totalAcumulado.toFixed(2)}`;

    // Registra el movimiento y guarda todas las categorías modificadas en UNA sola llamada cada uno,
    // y ambas cosas ocurren en paralelo en vez de una después de la otra
    await Promise.all([
      agregarMovimiento(fecha, 'ingreso', 'General', resultado.monto, resultado.descripcion),
      guardarCambiosCategorias(),
    ]);

    await notificarATodos(sock, respuesta);

  } else if (resultado.tipo === 'gasto') {
    // Busca la fila de esa categoría y actualiza Gastado y Restante
    const filaCategoria = filasCategorias.find(f => f.get('Categoria') === resultado.categoria);

    if (!filaCategoria) {
      await sock.sendMessage(remitente, { text: `Registré el gasto pero no encontré la categoría "${resultado.categoria}" en la hoja.` });
      return;
    }

    const presupuesto = parseFloat(filaCategoria.get('Presupuesto')) || 0;
    const gastadoActual = parseFloat(filaCategoria.get('Gastado')) || 0;
    const nuevoGastado = gastadoActual + resultado.monto;
    const restante = presupuesto - nuevoGastado;

    filaCategoria.set('Gastado', nuevoGastado);
    filaCategoria.set('Restante', restante);

    // Registra el movimiento y guarda la categoría modificada en paralelo
    await Promise.all([
      agregarMovimiento(fecha, 'gasto', resultado.categoria, resultado.monto, resultado.descripcion),
      guardarCambiosCategorias(),
    ]);

    const emoji = restante < 0 ? '⚠️' : '✅';
    const comentario = resultado.comentario ? `\n${resultado.comentario}` : '';
    await notificarATodos(sock, `${emoji} Gasto registrado: $${resultado.monto} en ${resultado.categoria}\nTe quedan $${restante.toFixed(2)} de $${presupuesto.toFixed(2)} en esta categoría.${comentario}`);
  }
}

async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('sesion_whatsapp');

  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' })
  });

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      qrcode.generate(qr, { small: true });
      ultimoQR = qr;
    }

    if (connection === 'close') {
      const debeReconectar = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Conexión cerrada. ¿Reconectar?', debeReconectar);
      if (debeReconectar) iniciarBot();
    } else if (connection === 'open') {
      console.log('✅ Bot conectado a WhatsApp');
      ultimoQR = null;
    }
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messages.upsert', async (m) => {
    const mensaje = m.messages[0];
    if (!mensaje.message || mensaje.key.fromMe) return;

    const texto = mensaje.message.conversation || mensaje.message.extendedTextMessage?.text || '';
    const remitente = mensaje.key.remoteJid;
    const documento = mensaje.message.documentMessage
      || mensaje.message.documentWithCaptionMessage?.message?.documentMessage;

    // Solo procesa mensajes de chats autorizados.
    if (!CHATS_PERMITIDOS.includes(remitente)) {
      console.log('⛔ Mensaje ignorado, chat no autorizado:', remitente);
      return;
    }

    // Si llega un PDF, lo agrega a la biblioteca en vez de procesarlo como texto
    if (documento && documento.mimetype === 'application/pdf') {
      console.log('📄 PDF recibido:', documento.fileName);
      const nombreLibro = documento.fileName?.replace('.pdf', '') || `Libro ${Date.now()}`;
      try {
        await sock.sendMessage(remitente, { text: `📖 Procesando "${nombreLibro}"... si es un libro grande esto puede tardar varios minutos, te aviso cuando esté listo.` });

        // Descarga como buffer (lo necesitamos completo para extraer el texto del PDF)
        const buffer = await downloadMediaMessage(mensaje, 'buffer', {});

        // Sube el PDF original a Drive (para tenerlo guardado) y en paralelo
        // procesa el texto: lo trocea y genera los embeddings para búsqueda
        const [driveFileId, embeddingsFileId] = await Promise.all([
          subirLibroDrive(buffer, documento.fileName || `${nombreLibro}.pdf`),
          procesarLibroParaBusqueda(buffer, nombreLibro),
        ]);

        await agregarLibro(nombreLibro, driveFileId, embeddingsFileId);
        await agregarAlHistorial('Usuario', `[Subió el PDF "${nombreLibro}" a la biblioteca]`);
        await sock.sendMessage(remitente, { text: `📚 "${nombreLibro}" ya está listo en tu biblioteca. Pregúntame sobre este tema con "medicina: tu pregunta".` });
      } catch (error) {
        console.error('Error guardando el PDF:', error);
        await sock.sendMessage(remitente, { text: `No pude terminar de procesar "${nombreLibro}", intenta de nuevo.` });
      }
      return;
    }

    if (!texto) {
      console.log('⚠️ Mensaje sin texto ni PDF reconocido. Tipos presentes:', Object.keys(mensaje.message || {}));
      return;
    }

    console.log('📩 Mensaje recibido:', texto);

    // Comando especial para consultar solo la biblioteca de PDFs
    if (texto.toLowerCase().startsWith('medicina:')) {
      const pregunta = texto.slice(texto.indexOf(':') + 1).trim();
      await agregarAlHistorial('Usuario', texto);
      try {
        const libros = await obtenerLibros();
        const trozosRelevantes = await buscarTrozosRelevantes(pregunta, libros);
        const respuesta = await preguntarBiblioteca(pregunta, trozosRelevantes);
        await agregarAlHistorial('Bot', respuesta);
        await sock.sendMessage(remitente, { text: respuesta });
      } catch (error) {
        console.error('Error consultando biblioteca:', error);
        await sock.sendMessage(remitente, { text: 'Tuve un problema consultando tus libros, intenta de nuevo.' });
      }
      return;
    }

    try {
      await procesarMensaje(sock, remitente, texto);
    } catch (error) {
      console.error('Error procesando mensaje:', error);
      await sock.sendMessage(remitente, { text: 'Tuve un problema procesando tu mensaje, intenta de nuevo.' });
    }
  });
}

iniciarBot();
