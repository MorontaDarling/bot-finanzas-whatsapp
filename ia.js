require('dotenv').config();
const { GoogleGenAI } = require('@google/genai');

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Pausa de N milisegundos
function esperar(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const PERSONALIDAD = `Tu personalidad es una mezcla de: chistoso y relajado (usas humor natural, no forzado), motivador como un coach financiero (celebras los buenos hábitos, animas a seguir así), directo con toques de sarcasmo (no te andas con rodeos, sueltas alguna pulla ligera cuando aplica, sin ser cruel), y amigable/cálido de fondo (siempre se siente que estás del lado del usuario). Usa emojis con moderación, no en cada frase. Nunca seas condescendiente ni des sermones largos sobre finanzas — un comentario breve y con chispa es mejor que un párrafo.`;

async function interpretarMensaje(texto, nombresCategorias, intentos = 3) {
  const prompt = `Eres el asistente de un bot de finanzas personales por WhatsApp. ${PERSONALIDAD}

Analiza el siguiente mensaje y responde SOLO con un JSON, sin texto adicional, sin markdown, sin comillas triples.

Categorías disponibles: ${nombresCategorias.join(', ')}

Si el mensaje describe un INGRESO de dinero (salario, pago recibido, venta, etc.), responde:
{"tipo": "ingreso", "monto": <numero>, "descripcion": "<breve descripcion>", "comentario": "<comentario breve con tu personalidad sobre este ingreso, 1 frase>"}

Si el mensaje describe un GASTO, responde:
{"tipo": "gasto", "monto": <numero>, "categoria": "<una de las categorías disponibles, la que mejor encaje>", "descripcion": "<breve descripcion>", "comentario": "<comentario breve con tu personalidad sobre este gasto, 1 frase>"}

Si el mensaje NO es ni un ingreso ni un gasto (saludos, preguntas, pedidos de investigar algo, charla casual, cualquier otra cosa), responde:
{"tipo": "chat"}

Mensaje: "${texto}"`;

  for (let intento = 1; intento <= intentos; intento++) {
    try {
      const respuesta = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: prompt,
      });

      const textoRespuesta = respuesta.text.trim();

      try {
        return JSON.parse(textoRespuesta);
      } catch (errorParseo) {
        console.error('No se pudo interpretar la respuesta de la IA:', textoRespuesta);
        return { tipo: 'chat' };
      }

    } catch (error) {
      const esErrorTemporal = error?.status === 503 || error?.status === 429;

      if (esErrorTemporal && intento < intentos) {
        const esperaMs = 2000 * intento;
        console.log(`⏳ Gemini no disponible (intento ${intento}/${intentos}), reintentando en ${esperaMs / 1000}s...`);
        await esperar(esperaMs);
        continue;
      }

      throw error;
    }
  }
}

// Para mensajes que NO son ingreso/gasto: responde libremente, y si hace falta
// información actual o de investigación, usa búsqueda de Google en tiempo real.
// "historial" es una lista de mensajes previos {rol, texto} para que tenga contexto.
async function responderLibre(texto, intentos = 3, historial = []) {
  const contextoConversacion = historial.length > 0
    ? `\nEsto es lo que han hablado recientemente (más reciente al final), úsalo como contexto si el mensaje nuevo hace referencia a algo de aquí:\n${historial.map(m => `${m.rol}: ${m.texto}`).join('\n')}\n`
    : '';

  const prompt = `Eres el asistente de un bot de finanzas personales por WhatsApp, pero también puedes ayudar con cualquier otro tema cuando no se trate de registrar un ingreso o gasto. ${PERSONALIDAD}
${contextoConversacion}
Si la pregunta requiere información actual, datos, hechos, o investigación (precios, noticias, definiciones, comparaciones, cualquier cosa que no sepas de memoria con certeza), usa la búsqueda de Google para responder con información real y actualizada. Si es solo charla casual, responde directo con tu personalidad, sin necesidad de buscar nada.

Mensaje del usuario: "${texto}"`;

  for (let intento = 1; intento <= intentos; intento++) {
    try {
      const respuesta = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      return respuesta.text.trim();

    } catch (error) {
      const esErrorTemporal = error?.status === 503 || error?.status === 429;

      if (esErrorTemporal && intento < intentos) {
        const esperaMs = 2000 * intento;
        console.log(`⏳ Gemini no disponible (intento ${intento}/${intentos}), reintentando en ${esperaMs / 1000}s...`);
        await esperar(esperaMs);
        continue;
      }

      console.error('Error en responderLibre:', error);
      return 'Se me trabó el cerebro un segundo 🤖 intenta de nuevo en un momento.';
    }
  }
}

// Responde una pregunta usando ÚNICAMENTE los trozos de texto más relevantes
// encontrados en la biblioteca (ya no manda los PDFs completos, evita el límite de contexto)
async function preguntarBiblioteca(pregunta, trozosRelevantes, intentos = 3) {
  if (trozosRelevantes.length === 0) {
    return 'Todavía no tienes ningún libro en tu biblioteca. Mándame un PDF para agregarlo primero.';
  }

  const librosUsados = [...new Set(trozosRelevantes.map(t => t.nombreLibro))];
  const contexto = trozosRelevantes.map((t, i) => `[Fragmento ${i + 1} — de "${t.nombreLibro}"]\n${t.texto}`).join('\n\n');

  const instruccion = `Eres un asistente académico. Responde la siguiente pregunta ÚNICAMENTE con base en los fragmentos de texto de abajo (extraídos de: ${librosUsados.join(', ')}). No uses conocimiento general ni información de internet. Si la respuesta no está en estos fragmentos, dilo claramente en vez de inventar o suponer. Al final, menciona de qué libro sacaste la información.

Fragmentos disponibles:
${contexto}

Pregunta: "${pregunta}"`;

  for (let intento = 1; intento <= intentos; intento++) {
    try {
      const respuesta = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: instruccion,
      });

      return respuesta.text.trim();

    } catch (error) {
      const esErrorTemporal = error?.status === 503 || error?.status === 429;

      if (esErrorTemporal && intento < intentos) {
        const esperaMs = 2000 * intento;
        console.log(`⏳ Gemini no disponible (intento ${intento}/${intentos}), reintentando en ${esperaMs / 1000}s...`);
        await esperar(esperaMs);
        continue;
      }

      console.error('Error consultando la biblioteca:', error);
      return 'Tuve un problema leyendo tus libros, intenta de nuevo en un momento.';
    }
  }
}

module.exports = { interpretarMensaje, responderLibre, preguntarBiblioteca };
