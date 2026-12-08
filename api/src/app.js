// La app se arma acá y se levanta en server.js, así Supertest puede probarla sin abrir el puerto.
const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth.routes');
const donantesRoutes = require('./routes/donantes.routes');
const aptitudRoutes = require('./routes/aptitud.routes');
const institucionesRoutes = require('./routes/instituciones.routes');
const necesidadesRoutes = require('./routes/necesidades.routes');
const convocatoriasRoutes = require('./routes/convocatorias.routes');
const coberturaRoutes = require('./routes/cobertura.routes');
const alertasRoutes = require('./routes/alertas.routes');
const pushRoutes = require('./routes/push.routes');
const unidadesRoutes = require('./routes/unidades.routes');
const franjasRoutes = require('./routes/franjas.routes');
const turnosRoutes = require('./routes/turnos.routes');
const donacionesRoutes = require('./routes/donaciones.routes');
const publicoRoutes = require('./routes/publico.routes');
const transferenciasRoutes = require('./routes/transferencias.routes');
const cierreRoutes = require('./routes/cierre.routes');
const panelRoutes = require('./routes/panel.routes');
const estadisticasRoutes = require('./routes/estadisticas.routes');

const app = express();
// CORS: qué sitios pueden llamar a la API desde el navegador.
// En producción, solo los de CORS_ORIGEN (el front publicado; varios, separados por coma).
// Sin la variable (desarrollo y tests) se acepta cualquiera, como hasta ahora
const origenesPermitidos = process.env.CORS_ORIGEN?.split(',').map((origen) => origen.trim()).filter(Boolean);
app.use(cors({ origin: origenesPermitidos?.length ? origenesPermitidos : true }));
app.use(express.json());

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api/donantes', donantesRoutes);
app.use('/api/donantes', aptitudRoutes); // cuestionario y habilitación (TAREA-3)
app.use('/api/instituciones', institucionesRoutes);
app.use('/api/necesidades', necesidadesRoutes);
app.use('/api/necesidades', convocatoriasRoutes); // selección de donantes a convocar (TAREA-8)
app.use('/api/necesidades', coberturaRoutes); // búsqueda de cobertura en la red (TAREA-14)
app.use('/api/alertas', alertasRoutes); // alertas al donante (TAREA-11)
app.use('/api/push', pushRoutes); // suscripción a notificaciones push (TAREA-11)
app.use('/api/unidades', unidadesRoutes); // ingreso de unidades de sangre (TAREA-5)
app.use('/api/franjas', franjasRoutes); // agenda de la institución (TAREA-10)
app.use('/api/turnos', turnosRoutes); // reserva de turnos del donante (TAREA-10)
app.use('/api/donaciones', donacionesRoutes); // registro de la donación e historial (DV-11)
app.use('/api/publico', publicoRoutes); // datos de la página de inicio, sin login
app.use('/api/transferencias', transferenciasRoutes); // transferencias entre instituciones (TAREA-12)
app.use('/api/convocatorias', cierreRoutes); // qué pasa con la convocatoria cuando la necesidad se cubre (TAREA-13)
app.use('/api/panel', panelRoutes); // cuadro de stock contra demanda (TAREA-15)
app.use('/api/estadisticas', estadisticasRoutes); // estadísticas de convocatorias y donaciones (TAREA-19)

// Express 5 manda acá también los errores de las rutas async, sin necesidad de try/catch
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { codigo: 'DATOS_INVALIDOS', mensaje: 'El cuerpo del pedido no es un JSON válido' } });
  }
  console.error(err);
  res.status(500).json({ error: { codigo: 'ERROR_INTERNO', mensaje: 'Error interno del servidor' } });
});

module.exports = app;
