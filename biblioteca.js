require('dotenv').config();
const { google } = require('googleapis');
const { JWT } = require('google-auth-library');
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

// Sube el PDF original a Google Drive de forma permanente (para tenerlo guardado,
// aunque las consultas ya no lo usen directo — usan el archivo de embeddings)
async function subirLibroDrive(streamOBuffer, nombreArchivo) {
  const cuerpo = Buffer.isBuffer(streamOBuffer) ? Readable.from(streamOBuffer) : streamOBuffer;
  const respuesta = await drive.files.create({
    requestBody: { name: nombreArchivo, parents: [CARPETA_DRIVE_ID] },
    media: { mimeType: 'application/pdf', body: cuerpo },
    fields: 'id',
  });
  return respuesta.data.id;
}

// Registra un libro en la hoja "Biblioteca": el PDF original y su archivo de embeddings (ambos permanentes en Drive)
async function agregarLibro(nombre, driveFileIdPDF, embeddingsFileId) {
  const hoja = doc.sheetsByTitle['Biblioteca'];
  await hoja.addRow({
    Nombre: nombre,
    DriveFileId: driveFileIdPDF,
    EmbeddingsFileId: embeddingsFileId,
  });
}

async function obtenerLibros() {
  await doc.loadInfo();
  const hoja = doc.sheetsByTitle['Biblioteca'];
  const filas = await hoja.getRows();
  return filas
    .filter(fila => fila.get('EmbeddingsFileId'))
    .map(fila => ({ nombre: fila.get('Nombre'), embeddingsFileId: fila.get('EmbeddingsFileId') }));
}

module.exports = { subirLibroDrive, agregarLibro, obtenerLibros };
