# Base de demo

Una base **aparte** (`donavida_demo`), con unos 6 meses de actividad de una red de 4 instituciones del Alto Valle y los casos de la presentación listos para hoy. Tu base de desarrollo y los puertos de siempre (3000 y 5173) no se tocan.

## Cómo levantarla

Con Docker Desktop abierto:

| Dónde | Comando | Qué hace |
|---|---|---|
| `api/` | `npm run demo:preparar` | Borra y vuelve a crear la base de demo. Tarda alrededor de un minuto y al final muestra la comprobación: tiene que dar todo **OK** |
| `api/` | `npm run demo:api` | La API contra esa base, en el puerto 3200 |
| `web/` | `npm run demo` | El front contra esa API, en **http://localhost:5200** |

- **Las fechas son relativas a hoy:** hay que prepararla la mañana de la presentación (o el mismo día, antes de mostrarla).
- **Para empezar de cero** (por ejemplo, después de un ensayo): cerrar la API de demo, volver a correr `npm run demo:preparar` y levantarla de nuevo.
- Los correos que manda la demo (recordatorios, alertas) llegan a Mailpit: http://localhost:8025.

## Usuarios

La clave de todos es `Demo2026`.

| Usuario | Quién es |
|---|---|
| `admin@demo.test` | Administración de la red |
| `regional@demo.test` | Hospital Regional del Valle (Neuquén): la institución de la demo. También `guardia.regional@demo.test` |
| `limay@demo.test` | Clínica del Limay (Neuquén) |
| `altovalle@demo.test` | Hospital Comunitario Alto Valle (Cipolletti) |
| `confluencia@demo.test` | Centro de Hemoterapia Confluencia (Plottier): banco de sangre, presta a los hospitales |
| `ruta7@demo.test` | Clínica Ruta 7 (Centenario): pidió el alta y todavía no está aprobada |
| `lucia@demo.test` | Donante O+, donó 2 veces este año y tiene **turno hoy** en el Regional |
| `martin@demo.test` | Donante O+: ayer le llegó una **alerta** que todavía no contestó |
| `sofia@demo.test` | Donante B+: **donó hace 20 días**, todavía no puede volver a donar |
| `diego@demo.test` | Donante O+: **se tatuó** hace 2 meses, diferido por el cuestionario |
| `tomas@demo.test` | Donante recién registrado, **sin grupo sanguíneo** |

Hay además unos 430 donantes más, con correos como `nombre.apellido23@demo.test` y la misma clave.

## Qué muestra cada pantalla

**Donantes**
- **Lucía:** carné con 2 donaciones y el **QR del turno de hoy** (al registrar la de hoy llega a 3, el máximo del año para las mujeres), su historial con el comprobante en PDF de cada donación y la tarjeta para compartir.
- **Martín:** la alerta de la cirugía programada del Regional. Puede aceptarla y reservar un turno para mañana: el carné pasa a mostrar el QR.
- **Sofía:** el carné dice desde qué fecha puede volver a donar.
- **Diego:** no habilitado, con el motivo (el tatuaje) y la fecha de reingreso.
- **Tomás:** no sabe su grupo, así que no lo convocan: en Inicio aparece **"Doná sin esperar una convocatoria"** con los centros cercanos y sus horarios. Cuando el hospital registra su donación, carga el grupo que dio el laboratorio y queda **verificado** en su perfil (antes de donar, el carné dice que se determina en su primera donación).

**Hospital Regional del Valle** (`regional@demo.test`)
- **Necesidades:**
  - una **urgente de O−** publicada hoy temprano y todavía sin convocar. La búsqueda en la red propone **2 unidades del banco de sangre**; las otras 4 se convocan entre los donantes O− cercanos;
  - **8 unidades de O+** para una cirugía programada, convocada hace 3 días, con 2 unidades de O+ que el banco de sangre ya mandó (**en camino**);
  - 6 meses de historial: cubiertas con donantes, con transferencias o con las dos, vencidas sin cubrir y alguna cerrada a mano.
- **Agenda y turnos:** turnos de hoy (entre ellos el de Lucía, para **escanear su carné** y registrar la donación) y de los próximos días.
- **Stock:** unidades por vencer y alguna vencida **pendiente de descarte**.
- **Stock y demanda (glóbulos rojos):** **O− en rojo**, **A+ en amarillo** y el resto en verde. La tasa de presentación sale del historial.
- **Transferencias:**
  - una **para responder**: la Clínica del Limay pide 3 unidades de B+;
  - una **en camino**: la del banco de sangre, para confirmar la recepción;
  - el historial.
- **Estadísticas:** 6 meses de necesidades, tiempos de cobertura, respuesta de los donantes y unidades vencidas.

**Administración** (`admin@demo.test`)
- La **Clínica Ruta 7**, esperando la aprobación.
- Stock y demanda y las estadísticas de **toda la red**.

## Cómo se arma (para explicarlo)

Los scripts están en `api/scripts/demo/`:
- `mundo.js`: las instituciones, las personas y los parámetros;
- `simulacion.js`: la simulación;
- `preparar.js`: lo arma todo;
- `comprobar.js`: verifica cada pantalla.

**Todo es ficticio:**
- personas e instituciones inventadas; las direcciones y coordenadas son de cada ciudad, para que el mapa tenga sentido;
- DNI desde el 90.000.000, un rango que todavía no está asignado;
- correos `@demo.test`, un dominio reservado: nunca le llega un correo a una persona real.

**La simulación avanza día por día y respeta las reglas del sistema:**
- convoca solo a donantes con grupo compatible, habilitados (cuestionario respondido, 2 meses desde la última donación, sin pasar el tope del año y sin diferimientos), con las alertas activas, dentro de los 20 km y con menos de 4 alertas en el mes;
- recorta cada convocatoria al cupo libre de la agenda y a lo que falta;
- el que acepta reserva un turno con lugar. Ese día dona, no pasa el control médico o no viene;
- cada donación crea su unidad y suma a la necesidad; cuando se completa, la necesidad se cierra y se cancelan las alertas de los que todavía no habían ido;
- las unidades vencen a los 42 días (glóbulos rojos) o a los 5 (plaquetas): se usa primero la que vence antes, y las vencidas se descartan unos días después;
- las transferencias pasan por pendiente, aceptada y recibida, o se rechazan o vencen. Solo se presta lo que deja a la otra institución por encima de su mínimo.

**Lo que hace el sistema se hace con sus propias funciones:** el cuestionario de aptitud, los 2 meses después de cada donación (y el tope del año), el "no apto" del control médico y las transferencias de hoy.

**Al final, el script verifica con las funciones de la API** que cada pantalla muestre lo que dice esta guía. También revisa que, al arrancar, la API no tenga nada vencido sin marcar.

**La semilla del azar es fija:** el mismo día, sale siempre la misma historia.

## Supuestos

Lo que no sale del sistema son supuestos de la demo. Están marcados como `SUPUESTO` en el código:

| Supuesto | Valor |
|---|---|
| Consumo diario de glóbulos rojos | Regional 3, Alto Valle 1,6, Limay 1,2, banco 0,3 (y plaquetas, menos) |
| Lo que llega por fuera de DonaVida (colectas, reposición de familiares, centro regional) | 88 % del consumo de cada hospital |
| Distribución de grupos | Aproximada: O+ 45 %, A+ 30 %, B+ 8 %, O− 8 %, A− 4 %, AB+ 2 %, B− 2 %, AB− 1 % |
| Vacaciones | Lo que llega por colectas y reposición baja en enero (−30 %) y julio (−25 %), y un poco en febrero y diciembre |
| Respuesta a una alerta | Cada donante acepta entre 2 y 7 de cada 10; el 22 % rechaza; el resto no contesta |
| Turnos | 5 % cancela, 10 % no viene y 7 % no pasa el control médico |
| Cobertura en la red | Cuando hay unidades, 6 de cada 10 veces el hospital las pide; 82 % se aceptan, 10 % se rechazan y el resto vence sin respuesta |
| Plaquetas | Casi siempre se resuelven con el centro regional: solo 3 de cada 10 faltas terminan en una necesidad publicada |

## Qué decir en la presentación

> "Las pantallas muestran datos de demostración, generados con un script reproducible que sigue las reglas del propio sistema. Las personas y las instituciones son ficticias, y los porcentajes que no salen del sistema están declarados como supuestos."

## Ojo

- Corre **solo contra un Postgres local** (el de Docker). No sirve para producción.
- Es independiente de `npm run seed:historial`, que escribe un historial simulado en **tu base de desarrollo**. La demo no lo necesita.
