const nodemailer = require('nodemailer');

// Dos formas de mandar un correo, según dónde corre la API:
//   - producción (con BREVO_API_KEY): por la API de Brevo, por HTTPS. El hosting bloquea las conexiones SMTP
//     de salida (para que no se use para spam), pero no HTTPS
//   - desarrollo (sin BREVO_API_KEY): por SMTP. Los recibe Mailpit (docker compose) y se ven en http://localhost:8025
// En los dos casos, si el envío no termina en 10 segundos se corta: quien se registra no se queda esperando
const ESPERA_MAXIMA_MS = 10 * 1000;

const transporte = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'localhost',
  port: Number(process.env.SMTP_PORT) || 1025,
  auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  connectionTimeout: ESPERA_MAXIMA_MS,
  greetingTimeout: ESPERA_MAXIMA_MS,
  socketTimeout: ESPERA_MAXIMA_MS,
});

const REMITENTE = process.env.MAIL_FROM || 'DonaVida <no-responder@donavida.local>';

// "DonaVida <donavida.ar@gmail.com>" → { name: 'DonaVida', email: 'donavida.ar@gmail.com' } (lo que pide Brevo)
function separarRemitente(remitente) {
  const partes = remitente.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return partes ? { name: partes[1] || undefined, email: partes[2] } : { email: remitente.trim() };
}

// Brevo: POST /v3/smtp/email con la clave en el encabezado api-key (https://developers.brevo.com)
async function enviarPorBrevo({ to, subject, text, html }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: separarRemitente(REMITENTE), to: [{ email: to }], subject, textContent: text, htmlContent: html }),
    signal: AbortSignal.timeout(ESPERA_MAXIMA_MS),
  });
  if (!res.ok) {
    const detalle = await res.text().catch(() => '');
    throw new Error(`Brevo respondió ${res.status}: ${detalle.slice(0, 200)}`);
  }
}

// Todos los correos de DonaVida pasan por acá
function enviar(mensaje) {
  if (process.env.BREVO_API_KEY) return enviarPorBrevo(mensaje);
  return transporte.sendMail({ from: REMITENTE, ...mensaje });
}

// El nombre lo escribe el usuario: se escapa para que no pueda meter HTML en el correo
function escaparHtml(texto) {
  return String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// El enlace lleva al front, que toma el token de la URL y llama a POST /api/auth/verificar-email
async function enviarCorreoVerificacion({ email, nombre, token }) {
  const enlace = `${process.env.APP_URL || 'http://localhost:5173'}/?token=${encodeURIComponent(token)}`;
  await enviar({
    to: email,
    subject: 'Activá tu cuenta de DonaVida',
    text: [
      `Hola ${nombre}:`,
      '',
      'Para activar tu cuenta de DonaVida abrí este enlace (vence en 24 horas):',
      enlace,
      '',
      'Si no te registraste en DonaVida, ignorá este correo.',
    ].join('\n'),
    // Versión con formato: la mayoría de los clientes de correo muestran esta y usan el texto de respaldo
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5">Gracias por sumarte como donante. Para activar tu cuenta tocá el botón:</p>
        <p style="text-align:center;margin:32px 0">
          <a href="${enlace}" style="background:#c92a2a;color:#fff;text-decoration:none;font-weight:bold;padding:14px 28px;border-radius:999px;display:inline-block">Activar mi cuenta</a>
        </p>
        <p style="font-size:13px;color:#6b6262;line-height:1.5">El enlace vence en 24 horas. Si no te registraste en DonaVida, ignorá este correo.</p>
      </div>`,
  });
}

// TAREA-11: aviso a un donante convocado. Lleva el motivo, la institución y la distancia (DV-9)
async function enviarCorreoAlerta({ email, nombre, titulo, motivo, institucion, direccion, distanciaKm }) {
  const enlace = process.env.APP_URL || 'http://localhost:5173';
  await enviar({
    to: email,
    subject: titulo,
    text: [
      `Hola ${nombre}:`,
      '',
      `${institucion} (${direccion}, a ${distanciaKm} km) necesita donantes.`,
      `Por qué te llegó a vos: ${motivo}`,
      '',
      `Entrá a DonaVida para aceptar o rechazar: ${enlace}`,
    ].join('\n'),
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5"><strong>${escaparHtml(institucion)}</strong> necesita donantes.</p>
        <p style="font-size:15px;line-height:1.5;margin:0">📍 ${escaparHtml(direccion)} · a ${distanciaKm} km</p>
        <p style="font-size:14px;line-height:1.5;color:#6b6262">Por qué te llegó a vos: ${escaparHtml(motivo)}</p>
        <p style="text-align:center;margin:32px 0">
          <a href="${enlace}" style="background:#c92a2a;color:#fff;text-decoration:none;font-weight:bold;padding:14px 28px;border-radius:999px;display:inline-block">Ver la alerta</a>
        </p>
        <p style="font-size:13px;color:#6b6262;line-height:1.5">Podés pausar las alertas desde tu perfil.</p>
      </div>`,
  });
}

// TAREA-10 (DV-10): recordatorio el día anterior al turno, con la dirección y cómo llegar
async function enviarCorreoRecordatorio({ email, nombre, institucion, direccion, fecha, horaInicio, horaFin, enlaceMapa }) {
  await enviar({
    to: email,
    subject: `Mañana te esperamos en ${institucion}`,
    text: [
      `Hola ${nombre}:`,
      '',
      `Te recordamos tu turno para donar sangre: mañana ${fecha}, entre las ${horaInicio} y las ${horaFin}.`,
      `Dónde: ${institucion}, ${direccion}`,
      `Cómo llegar: ${enlaceMapa}`,
      '',
      'Antes de donar: desayuná liviano, tomá mucha agua y llevá tu DNI.',
      'Si no podés ir, cancelá el turno desde DonaVida así el lugar queda para otra persona.',
    ].join('\n'),
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5">Mañana te esperamos para donar sangre. ¡Gracias!</p>
        <div style="background:#f4eeec;border-radius:12px;padding:16px 20px;margin:24px 0">
          <p style="margin:0 0 8px;font-size:16px"><strong>📅 ${escaparHtml(fecha)}</strong>, de ${horaInicio} a ${horaFin}</p>
          <p style="margin:0;font-size:15px">📍 ${escaparHtml(institucion)} · ${escaparHtml(direccion)}</p>
        </div>
        <p style="text-align:center;margin:24px 0">
          <a href="${enlaceMapa}" style="background:#c92a2a;color:#fff;text-decoration:none;font-weight:bold;padding:14px 28px;border-radius:999px;display:inline-block">Cómo llegar</a>
        </p>
        <p style="font-size:14px;line-height:1.5">Antes de donar: desayuná liviano, tomá mucha agua y llevá tu DNI.</p>
        <p style="font-size:13px;color:#6b6262;line-height:1.5">Si no podés ir, cancelá el turno desde DonaVida así el lugar queda para otra persona.</p>
      </div>`,
  });
}

// TAREA-13 (DV-14): la necesidad se cubrió antes de que el donante fuera. Se le avisa que no hace falta
// que vaya y se le agradece igual (criterio: "el que viaja al hospital para nada no vuelve más")
async function enviarCorreoAgradecimiento({ email, nombre, institucion }) {
  await enviar({
    to: email,
    subject: `¡Gracias! Ya no hace falta que vayas a ${institucion}`,
    text: [
      `Hola ${nombre}:`,
      '',
      `${institucion} ya consiguió la sangre que necesitaba, así que no hace falta que vayas.`,
      'Gracias por estar: te vamos a avisar la próxima vez que haga falta.',
    ].join('\n'),
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5"><strong>${escaparHtml(institucion)}</strong> ya consiguió la sangre que necesitaba, así que <strong>no hace falta que vayas</strong>.</p>
        <p style="font-size:16px;line-height:1.5">¡Gracias por estar! Te vamos a avisar la próxima vez que haga falta.</p>
      </div>`,
  });
}

// TAREA-13 (DV-14): la necesidad se cubrió y el hospital pide a los que tenían turno que elijan otro día
async function enviarCorreoReprogramar({ email, nombre, institucion, fecha, horaInicio, horaFin }) {
  const enlace = process.env.APP_URL || 'http://localhost:5173';
  await enviar({
    to: email,
    subject: `${institucion} te pide cambiar el día de tu turno`,
    text: [
      `Hola ${nombre}:`,
      '',
      `${institucion} ya consiguió la sangre que necesitaba y te pide que elijas otro día para donar.`,
      `Tu turno del ${fecha} (de ${horaInicio} a ${horaFin}) sigue reservado hasta que lo cambies.`,
      '',
      `Elegí otro horario en DonaVida: ${enlace}`,
    ].join('\n'),
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5"><strong>${escaparHtml(institucion)}</strong> ya consiguió la sangre que necesitaba y te pide que <strong>elijas otro día</strong> para donar.</p>
        <div style="background:#f4eeec;border-radius:12px;padding:16px 20px;margin:24px 0">
          <p style="margin:0;font-size:15px">Tu turno del <strong>${escaparHtml(fecha)}</strong>, de ${horaInicio} a ${horaFin}, sigue reservado hasta que lo cambies.</p>
        </div>
        <p style="text-align:center;margin:24px 0">
          <a href="${enlace}" style="background:#c92a2a;color:#fff;text-decoration:none;font-weight:bold;padding:14px 28px;border-radius:999px;display:inline-block">Elegir otro día</a>
        </p>
      </div>`,
  });
}

// Recuperar la cuenta: enlace para elegir una contraseña nueva (vence en 1 hora y sirve una sola vez)
async function enviarCorreoRestablecer({ email, nombre, token }) {
  const enlace = `${process.env.APP_URL || 'http://localhost:5173'}/?restablecer=${encodeURIComponent(token)}`;
  await enviar({
    to: email,
    subject: 'Elegí una contraseña nueva para DonaVida',
    text: [
      `Hola ${nombre}:`,
      '',
      'Pediste cambiar la contraseña de tu cuenta de DonaVida. Para elegir una nueva abrí este enlace (vence en 1 hora):',
      enlace,
      '',
      'Si no lo pediste vos, ignorá este correo: tu contraseña sigue siendo la misma.',
    ].join('\n'),
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5">Pediste cambiar la contraseña de tu cuenta. Para elegir una nueva tocá el botón:</p>
        <p style="text-align:center;margin:32px 0">
          <a href="${enlace}" style="background:#c92a2a;color:#fff;text-decoration:none;font-weight:bold;padding:14px 28px;border-radius:999px;display:inline-block">Elegir una contraseña nueva</a>
        </p>
        <p style="font-size:13px;color:#6b6262;line-height:1.5">El enlace vence en 1 hora y sirve una sola vez. Si no lo pediste vos, ignorá este correo: tu contraseña sigue siendo la misma.</p>
      </div>`,
  });
}

// Aviso después del cambio: si no fue el dueño de la cuenta, se entera
async function enviarCorreoContrasenaCambiada({ email, nombre }) {
  await enviar({
    to: email,
    subject: 'Cambiaste tu contraseña de DonaVida',
    text: [
      `Hola ${nombre}:`,
      '',
      'La contraseña de tu cuenta de DonaVida se cambió recién.',
      'Si fuiste vos, no tenés que hacer nada. Si no fuiste vos, pedí una contraseña nueva desde "¿Olvidaste tu contraseña?" y avisale a la institución.',
    ].join('\n'),
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5">La contraseña de tu cuenta de DonaVida <strong>se cambió recién</strong>.</p>
        <p style="font-size:14px;line-height:1.5;color:#6b6262">Si fuiste vos, no tenés que hacer nada. Si no fuiste vos, pedí una contraseña nueva desde "¿Olvidaste tu contraseña?" y avisale a la institución.</p>
      </div>`,
  });
}

// Alguien intentó registrarse con el email o el DNI de una cuenta que ya existe. La pantalla del registro no lo dice
// (así no se puede averiguar quién es donante probando datos): se le avisa acá, solo al dueño de la cuenta
async function enviarCorreoIntentoRegistro({ email, nombre, porDocumento }) {
  const enlace = process.env.APP_URL || 'http://localhost:5173';
  const que = porDocumento ? 'tu número de documento' : 'tu correo';
  await enviar({
    to: email,
    subject: 'Alguien intentó crear una cuenta de DonaVida con tus datos',
    text: [
      `Hola ${nombre}:`,
      '',
      `Alguien intentó registrarse en DonaVida con ${que}, pero ya tenés una cuenta.`,
      `Si fuiste vos, iniciá sesión en ${enlace}. Si no te acordás la contraseña, usá "¿Olvidaste tu contraseña?".`,
      'Si no fuiste vos, no tenés que hacer nada: tu cuenta sigue igual.',
    ].join('\n'),
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1a1a">
        <h1 style="color:#c92a2a;font-size:24px;margin:0 0 24px">DonaVida</h1>
        <p style="font-size:16px;line-height:1.5">Hola ${escaparHtml(nombre)}:</p>
        <p style="font-size:16px;line-height:1.5">Alguien intentó registrarse en DonaVida con <strong>${que}</strong>, pero ya tenés una cuenta.</p>
        <p style="font-size:16px;line-height:1.5">Si fuiste vos, iniciá sesión. Si no te acordás la contraseña, usá "¿Olvidaste tu contraseña?".</p>
        <p style="text-align:center;margin:32px 0">
          <a href="${enlace}" style="background:#c92a2a;color:#fff;text-decoration:none;font-weight:bold;padding:14px 28px;border-radius:999px;display:inline-block">Ir a DonaVida</a>
        </p>
        <p style="font-size:13px;color:#6b6262;line-height:1.5">Si no fuiste vos, no tenés que hacer nada: tu cuenta sigue igual.</p>
      </div>`,
  });
}

module.exports = {
  enviarCorreoVerificacion,
  enviarCorreoIntentoRegistro,
  enviarCorreoRestablecer,
  enviarCorreoContrasenaCambiada,
  enviarCorreoAlerta,
  enviarCorreoRecordatorio,
  enviarCorreoAgradecimiento,
  enviarCorreoReprogramar,
};
