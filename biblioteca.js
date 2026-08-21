require('dotenv').config();
const { google } = require('googleapis');
const { JWT } = require('google-auth-library');
const { GoogleGenAI } = require('@google/genai');
const { Readable } = require('stream');
const { doc } = require('./sheets');

const credenciales = process.env.GOOGLE_CREDENTIALS_JSON
  ? JSON.parse(process.env.GOOGLE_CREDENTIALS_JSON)
  : require('./credenciales.json');

const CARPETA_DRIVE_ID = '1JlhFFKL-Xoa7Ji1Sv7f4Hl4md6SzIz6l';

const authDrive = new JWT({
  email: credenciales.client_email,
  key: credenciales.private_key,
  scopes: ['https://www.googleapis.com/auth/drive'],
});

const drive = google.drive({ version: 'v3', auth: authDrive });
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Gemini borra los archivos subidos a las 48h; refrescamos un poco antes para estar seguros
const TIEMPO_VIDA_GEMINI_MS = 47 * 60 * 60 * 1000;

// Sube el PDF a Google Drive de forma permanente (dentro de la carpeta compartida)
// Recibe un STREAM (no un buffer completo) para no cargar archivos grandes en memoria
async function subirLibroDrive(streamOBuffer, nombreArchivo) {
  const cuerpo = Buffer.isBuffer(streamOBuffer) ? Readable.from(streamOBuffer) : streamOBuffer;
  const respuesta = await drive.files.create({
    requestBody: { name: nombreArchivo, parents: [CARPETA_DRIVE_ID] },
    media: { mimeType: 'application/pdf', body: cuerpo },
    fields: 'id',
  });
  return respuesta.data.id;
}

// Descarga el PDF desde Drive (para volver a subirlo a Gemini cuando haga falta)
async function descargarLibroDrive(driveFileId) {
  const respuesta = await drive.files.get(
    { fileId: driveFileId, alt: 'media' },
    { responseType: 'arraybuffer' }
  );
  return Buffer.from(respuesta.data);
}

// Sube el PDF a Gemini (temporal, dura 48h) para que el modelo pueda leerlo
async function subirLibroGemini(buffer, nombreArchivo) {
  const archivoSubido = await ai.files.upload({
    file: new Blob([buffer], { type: 'application/pdf' }),
    config: { displayName: nombreArchivo },
  });

  // Espera a que Gemini termine de procesar el archivo antes de poder usarlo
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
  const hoja = doc.sheetsByTitle['Biblioteca'];
  await hoja.addRow({
    Nombre: nombre,
    Tema: tema,
    DriveFileId: driveFileId,
    GeminiFileId: '',
    GeminiFileFecha: '',
  });
}

// Revisa todos los libros de la biblioteca; si alguno ya expiró en Gemini
// (pasaron más de 48h), lo vuelve a subir automáticamente desde Drive
async function asegurarLibrosEnGemini() {
  const filas = await obtenerFilasBiblioteca();
  const archivosListos = [];

  for (const fila of filas) {
    const fechaSubida = fila.get('GeminiFileFecha');
    const yaExpiro = !fechaSubida || (Date.now() - new Date(fechaSubida).getTime()) > TIEMPO_VIDA_GEMINI_MS;

    if (yaExpiro) {
      console.log(`📚 Re-subiendo "${fila.get('Nombre')}" a Gemini (expiró o es nuevo)...`);
      const buffer = await descargarLibroDrive(fila.get('DriveFileId'));
      const archivoGemini = await subirLibroGemini(buffer, fila.get('Nombre'));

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