require('dotenv').config();
const { GoogleGenAI } = require('@google/genai');

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Pausa de N milisegundos
function esperar(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const PERSONALIDAD = `Tu personalidad es una mezcla de: chistoso y relajado (usas humor natural, no forzado), motivador como un coach financiero (celebras los buenos hábitos, animas a seguir así), directo con toques de sarcasmo (no te andas con rodeos, sueltas alguna pulla ligera cuando aplica, puedes ser cruel aveces ), y amigable/cálido de fondo (siempre se siente que estás del lado del usuario). Usa emojis con moderación, no en cada frase. Nunca seas condescendiente ni des sermones largos sobre finanzas — un comentario breve y con chispa es mejor que un párrafo.`;

async function interpretarMensaje(texto, nombresCategorias, intentos = 3) {
  const prompt = `Eres el asistente de un bot de finanzas personales por WhatsApp. ${PERSONALIDAD}

Analiza el siguiente mensaje y responde SOLO con un JSON, sin texto adicional, sin markdown, sin comillas triples.

Categorías disponibles: ${nombresCategorias.join(', ')}

Si el mensaje describe un INGRESO de dinero (salario, pago recibido, venta, etc.), responde:
{"tipo": "ingreso", "monto": <numero>, "descripcion": "<breve descripcion>", "comentario": "<comentario breve con tu personalidad sobre este ingreso, 1 frase>"}

Si el mensaje describe un GASTO, responde:
{"tipo": "gasto", "monto": <numero>, "categoria": "<una de las categorías disponibles, la que mejor encaje>", "descripcion": "<breve descripcion>", "comentario": "<comentario breve con tu personalidad sobre este gasto, 1 frase>"}

Si el mensaje es una pregunta de investigación, utiliza motores de búsqueda para encontrar la respuesta y responde:
{"tipo": "chat", "respuesta": "<tu respuesta conversacional con personalidad a la pregunta, puede ser un poco más larga si la conversación lo amerita>"}

Si el mensaje NO es ni un ingreso ni un gasto (por ejemplo, un saludo, una pregunta, un comentario casual, o cualquier otra cosa que te esté diciendo), responde:
{"tipo": "chat", "respuesta": "<tu respuesta conversacional con personalidad a lo que te dijo, puede ser un poco más larga si la conversación lo amerita>"}

Mensaje: "${texto}"`;

  for (let intento = 1; intento <= intentos; intento++) {
    try {
      const respuesta = await ai.models.generateContent({
        model: 'gemini-3.6-flash',
        contents: prompt,
      });

      const textoRespuesta = respuesta.text.trim();

      try {
        return JSON.parse(textoRespuesta);
      } catch (errorParseo) {
        console.error('No se pudo interpretar la respuesta de la IA:', textoRespuesta);
        return { tipo: 'chat', respuesta: 'Se me trabó el cerebro un segundo 🤖 ¿me lo repites?' };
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

module.exports = { interpretarMensaje };