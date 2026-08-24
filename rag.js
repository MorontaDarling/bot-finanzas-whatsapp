require('dotenv').config();
const pdfParse = require('pdf-parse');
const { GoogleGenAI } = require('@google/genai');
const { google } = require('googleapis');
const { JWT } = require('google-auth-library');
const { Readable } = require('stream');

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const credenciales = process.env.GOOGLE_CREDENTIALS_JSON
  ? JSON.parse(process.env.GOOGLE_CREDENTIALS_JSON)
  : require('./credenciales.json');

const authDrive = new JWT({
  email: credenciales.client_email,
  key: credenciales.private_key,
  scopes: ['https://www.googleapis.com/auth/drive'],
});
const drive = google.drive({ version: 'v3', auth: authDrive });

const CARPETA_DRIVE_ID = '1JlhFFKL-Xoa7Ji1Sv7f4Hl4md6SzIz6l';
const TAMANO_TROZO = 1500; // caracteres aproximados por trozo
const SOLAPE = 200; // caracteres que se repiten entre trozos, para no cortar ideas a la mitad

// Divide un texto largo en trozos pequeños y manejables
function trocearTexto(texto) {
  const trozos = [];
  let inicio = 0;
  while (inicio < texto.length) {
    const fin = Math.min(inicio + TAMANO_TROZO, texto.length);
    const trozo = texto.slice(inicio, fin).trim();
    if (trozo.length > 50) trozos.push(trozo);
    inicio += TAMANO_TROZO - SOLAPE;
  }
  return trozos;
}

// Convierte un texto en su "huella numérica" (embedding) para poder compararlo por significado
async function generarEmbedding(texto) {
  const respuesta = await ai.models.embedContent({
    model: 'gemini-embedding-001',
    contents: texto,
  });
  return respuesta.embeddings[0].values;
}

// Qué tan parecidos son dos embeddings (1 = idénticos, 0 = sin relación)
function similitudCoseno(a, b) {
  let punto = 0, normaA = 0, normaB = 0;
  for (let i = 0; i < a.length; i++) {
    punto += a[i] * b[i];
    normaA += a[i] * a[i];
    normaB += b[i] * b[i];
  }
  return punto / (Math.sqrt(normaA) * Math.sqrt(normaB));
}

// Procesa un PDF nuevo: saca el texto, lo trocea, genera embeddings de cada trozo,
// y guarda todo como un archivo JSON permanente en Drive
async function procesarLibroParaBusqueda(bufferPDF, nombreLibro) {
  const datosPDF = await pdfParse(bufferPDF);
  const trozos = trocearTexto(datosPDF.text);

  console.log(`📖 "${nombreLibro}": ${trozos.length} trozos de texto encontrados, generando embeddings...`);

  const trozosConEmbedding = [];
  for (let i = 0; i < trozos.length; i++) {
    const embedding = await generarEmbedding(trozos[i]);
    trozosConEmbedding.push({ texto: trozos[i], embedding });
    if (i % 20 === 0) console.log(`   ...${i}/${trozos.length} procesados`);
  }

  const contenidoJSON = JSON.stringify({ nombreLibro, trozos: trozosConEmbedding });

  const respuesta = await drive.files.create({
    requestBody: { name: `${nombreLibro}.embeddings.json`, parents: [CARPETA_DRIVE_ID] },
    media: { mimeType: 'application/json', body: Readable.from(Buffer.from(contenidoJSON)) },
    fields: 'id',
  });

  return respuesta.data.id;
}

async function descargarJSON(driveFileId) {
  const respuesta = await drive.files.get(
    { fileId: driveFileId, alt: 'media' },
    { responseType: 'json' }
  );
  return respuesta.data;
}

// Busca, entre TODOS los libros de la biblioteca, los trozos más relevantes para una pregunta
async function buscarTrozosRelevantes(pregunta, librosConEmbeddings, topK = 8) {
  const embeddingPregunta = await generarEmbedding(pregunta);
  let candidatos = [];

  for (const libro of librosConEmbeddings) {
    const datos = await descargarJSON(libro.embeddingsFileId);
    for (const trozo of datos.trozos) {
      const similitud = similitudCoseno(embeddingPregunta, trozo.embedding);
      candidatos.push({ texto: trozo.texto, nombreLibro: libro.nombre, similitud });
    }
  }

  candidatos.sort((a, b) => b.similitud - a.similitud);
  return candidatos.slice(0, topK);
}

module.exports = { procesarLibroParaBusqueda, buscarTrozosRelevantes };
