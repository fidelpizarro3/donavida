// Le pide al navegador la ubicación actual del donante (DV-2).
// La usa la convocatoria (TAREA-10) para calcular a cuántos km está del hospital.
// Devuelve { latitud, longitud } con 6 decimales (lo que guarda la base), o lanza un error con un texto claro.

// En iPhone y iPad hay dos permisos: el del sistema para Safari y el del sitio. Si alguno está cerrado,
// Safari no pregunta de nuevo: hay que decir dónde se habilita. (El iPad nuevo se presenta como Mac con pantalla táctil)
const esIOS = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

const SIN_PERMISO_IOS =
  'No pudimos usar tu ubicación. En el iPhone: Ajustes → Privacidad y seguridad → Localización → Sitios web de Safari → "Mientras se usa la app".'
const SIN_PERMISO = 'No diste permiso para usar tu ubicación: habilitalo desde el candado de la barra de direcciones del navegador.'

export function pedirUbicacion() {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('Este navegador no permite compartir la ubicación'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({
        latitud: Number(coords.latitude.toFixed(6)),
        longitud: Number(coords.longitude.toFixed(6)),
      }),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error(esIOS() ? SIN_PERMISO_IOS : SIN_PERMISO))
        } else if (err.code === err.TIMEOUT) {
          reject(new Error('Tardó demasiado en encontrar tu ubicación. Probá de nuevo, mejor con el GPS o el wifi prendidos.'))
        } else {
          reject(new Error('No se pudo obtener tu ubicación, probá de nuevo'))
        }
      },
      { enableHighAccuracy: false, timeout: 10000 }
    )
  })
}
