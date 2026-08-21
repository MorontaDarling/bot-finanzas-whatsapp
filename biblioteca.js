require('dotenv').config();
const { google } = require('googleapis');
const { GoogleGenAI } = require('@google/genai');
const { Readable } = require('stream');
const { doc } = require('./sheets');

// Librerías nativas para manejar archivos en el disco duro y no asfixiar la RAM
const fs = require('fs');
const path = require('path');
const os = require('os');

const CARPETA_DRIVE_ID = '1JlhFFKL-Xoa7Ji1Sv7f4Hl4md6SzIz6l';

const authDrive = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  "https://developers.google.com/oauthplayground" 
);

authDrive.setCredentials({
  refresh_token: process.env.GOOGLE_REFRESH_TOKEN
});

const drive = google.drive({ version: 'v3', auth: authDrive });
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const TIEMPO_VIDA_GEMINI_MS = 47 * 60 * 60 * 1000;

async function subirLibroDrive(streamOBuffer, nombreArchivo) {
  const cuerpo = Buffer.isBuffer(streamOBuffer) ? Readable.from(streamOBuffer) : streamOBuffer;
  const respuesta = await drive.files.create({
    requestBody: { name: nombreArchivo, parents: [CARPETA_DRIVE_ID] },
    media: { mimeType: 'application/pdf', body: cuerpo },
    fields: 'id',
  });
  return respuesta.data.id;
}

// 🟢 SOLUCIÓN DE MEMORIA 1: Descargamos el PDF directamente al disco duro de Render
async function descargarLibroDrive(driveFileId, nombreArchivoTemp) {
  const rutaTemp = path.join(os.tmpdir(), nombreArchivoTemp);
  const dest = fs.createWriteStream(rutaTemp);

  const respuesta = await drive.files.get(
    { fileId: driveFileId, alt: 'media' },
    { responseType: 'stream' } // Magia pura: evitamos que se almacene en RAM
  );

  return new Promise((resolve, reject) => {
    respuesta.data
      .pipe(dest)
      .on('finish', () => resolve(rutaTemp))
      .on('error', e => reject(e));
  });
}

// 🟢 SOLUCIÓN DE MEMORIA 2: Le pasamos a Gemini la ruta del archivo local
async function subirLibroGemini(rutaLocal, nombreArchivo) {
  const archivoSubido = await ai.files.upload({
    file: rutaLocal,
    config: { displayName: nombreArchivo },
  });

  let archivo = archivoSubido;
  while (archivo.state === 'PROCESSING') {
    await new Promise(resolve => setTimeout(resolve, 3000));
    archivo = await ai.files.get({ name: archivoSubido.name });
  }

  return archivo;
}

async function obtenerFilasBiblioteca() {
  await doc.loadInfo();
  const hoja = doc.sheetsByTitle['Biblioteca'];
  return hoja.getRows();
}

async function agregarLibro(nombre, tema, driveFileId) {
  await doc.loadInfo();
  const hoja = doc.sheetsByTitle['Biblioteca'];
  await hoja.addRow({
    Nombre: nombre,
    Tema: tema,
    DriveFileId: driveFileId,
    GeminiFileId: '',
    GeminiFileFecha: '',
  });
}

async function asegurarLibrosEnGemini() {
  const filas = await obtenerFilasBiblioteca();
  const archivosListos = [];

  for (const fila of filas) {
    const fechaSubida = fila.get('GeminiFileFecha');
    const yaExpiro = !fechaSubida || (Date.now() - new Date(fechaSubida).getTime()) > TIEMPO_VIDA_GEMINI_MS;

    if (yaExpiro) {
      console.log(`📚 Re-subiendo "${fila.get('Nombre')}" a Gemini...`);
      
      // Creamos un nombre válido para el sistema operativo
      const nombreLimpio = (fila.get('Nombre') || 'libro').replace(/[^a-zA-Z0-9.-]/g, '_') + '.pdf';
      
      // 1. Descargamos de Drive al disco
      const rutaTemp = await descargarLibroDrive(fila.get('DriveFileId'), nombreLimpio);
      
      // 2. Subimos a Gemini desde el disco
      const archivoGemini = await subirLibroGemini(rutaTemp, fila.get('Nombre'));

      // 3. 🟢 CLAVE: Borramos el archivo del disco para liberar espacio
      if (fs.existsSync(rutaTemp)) fs.unlinkSync(rutaTemp);

      fila.set('GeminiFileId', archivoGemini.uri);
      fila.set('GeminiFileFecha', new Date().toISOString());
      await fila.save();

      archivosListos.push({ uri: archivoGemini.uri, mimeType: archivoGemini.mimeType, nombre: fila.get('Nombre') });
    } else {
      archivosListos.push({ uri: fila.get('GeminiFileId'), mimeType: 'application/pdf', nombre: fila.get('Nombre') });
    }
  }

  return archivosListos;
}

module.exports = { subirLibroDrive, agregarLibro, asegurarLibrosEnGemini, obtenerFilasBiblioteca };