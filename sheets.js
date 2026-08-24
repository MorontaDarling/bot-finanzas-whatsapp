const { GoogleSpreadsheet } = require('google-spreadsheet');
const { JWT } = require('google-auth-library');
require('dotenv').config();

// 🔍 Diagnóstico temporal — esto NO imprime la clave, solo si existe y su tamaño
console.log('🔍 GOOGLE_CREDENTIALS_JSON detectada:', !!process.env.GOOGLE_CREDENTIALS_JSON);
console.log('🔍 Longitud de la variable:', process.env.GOOGLE_CREDENTIALS_JSON ? process.env.GOOGLE_CREDENTIALS_JSON.length : 0);

// En el servidor (Render) las credenciales vienen de una variable de entorno.
// En tu computadora, si esa variable no existe, cae al archivo local credenciales.json.
const credenciales = process.env.GOOGLE_CREDENTIALS_JSON
  ? JSON.parse(process.env.GOOGLE_CREDENTIALS_JSON)
  : require('./credenciales.json');

const ID_HOJA = '1KW8FigR_PE7AfRRR4mMpBore_QoRUNFq_nAfDxuyXNM';

const auth = new JWT({
  email: credenciales.client_email,
  key: credenciales.private_key,
  scopes: ['https://www.googleapis.com/auth/spreadsheets'],
});

const doc = new GoogleSpreadsheet(ID_HOJA, auth);

// Cache simple: solo vuelve a cargar la info del documento cada cierto tiempo,
// en vez de hacerlo en cada mensaje (eso ahorra una llamada completa a la API por mensaje)
let cargado = false;
let ultimaCarga = 0;
const TIEMPO_CACHE_MS = 60 * 1000; // 1 minuto

async function asegurarCargado() {
  const ahora = Date.now();
  if (!cargado || (ahora - ultimaCarga) > TIEMPO_CACHE_MS) {
    await doc.loadInfo();
    cargado = true;
    ultimaCarga = ahora;
  }
}

async function obtenerCategorias() {
  await asegurarCargado();
  const hoja = doc.sheetsByTitle['Categorias'];
  const filas = await hoja.getRows();
  return filas;
}

// Guarda TODOS los cambios pendientes de la hoja de Categorias en una sola
// llamada a la API, en vez de una llamada por cada fila modificada (fila.save())
async function guardarCambiosCategorias() {
  const hoja = doc.sheetsByTitle['Categorias'];
  await hoja.saveUpdatedCells();
}

async function agregarMovimiento(fecha, tipo, categoria, monto, descripcion) {
  await asegurarCargado();
  const hoja = doc.sheetsByTitle['Movimientos'];
  await hoja.addRow({ Fecha: fecha, Tipo: tipo, Categoria: categoria, Monto: monto, Descripcion: descripcion });
}

// Guarda un mensaje (del usuario o del bot) en la hoja "Historial", de forma permanente
async function agregarHistorial(rol, texto) {
  await asegurarCargado();
  const hoja = doc.sheetsByTitle['Historial'];
  await hoja.addRow({ Fecha: new Date().toISOString(), Rol: rol, Texto: texto });
}

// Trae los últimos N mensajes del historial, para dárselos de contexto a la IA
async function obtenerHistorialReciente(limite = 12) {
  await asegurarCargado();
  const hoja = doc.sheetsByTitle['Historial'];
  const filas = await hoja.getRows();
  return filas.slice(-limite).map(fila => ({ rol: fila.get('Rol'), texto: fila.get('Texto') }));
}

module.exports = { obtenerCategorias, agregarMovimiento, guardarCambiosCategorias, agregarHistorial, obtenerHistorialReciente, doc };