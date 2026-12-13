/* Las reglas del sistema. Cada una declara la forma de fila que necesita, no la entidad a la
   que pertenece; system.ts las nombra desde cada entidad. Solo pueden ver una fila: las reglas
   entre filas o entre tablas (superposición de clases, disponibilidad del docente) van en la app. */

import {problem, type Problem} from 'system-definition';
import {zonaHoraria} from './value-types.js';

type Rol = 'alumno' | 'docente' | 'administrador';

/* La jerarquía usuario → alumno | docente es disjunta: la fk (id, rol) → usuarios(id, rol)
   ata la fila de subtipo al rol del usuario, y estas reglas fijan cuál es ese rol. */
function rolFijo(esperado: Rol) {
    return (fila: {rol: Rol | null}): readonly Problem[] =>
        fila.rol === null || fila.rol === esperado ? [] : [problem('rol', `rol.debeSer.${esperado}`, 'regular')];
}
export const rolAlumno = rolFijo('alumno');
export const rolDocente = rolFijo('docente');

/* La amistad es simétrica: se guarda una sola vez, con el par ordenado. Eso descarta a la vez
   el duplicado (B,A) y la amistad consigo mismo. */
export const amistadOrdenada = (fila: {alumno_a: string | null, alumno_b: string | null}): readonly Problem[] =>
    fila.alumno_a === null || fila.alumno_b === null || fila.alumno_a < fila.alumno_b
        ? [] : [problem('alumno_b', 'amistad.parOrdenado', 'regular')];

// el par de dos alumnos tal como lo guarda amistades: el mismo orden que exige amistadOrdenada
export const parDeAmistad = (uno: string, otro: string): {alumno_a: string, alumno_b: string} =>
    uno < otro ? {alumno_a: uno, alumno_b: otro} : {alumno_a: otro, alumno_b: uno};

const FORMA_DE_URL = /^https?:\/\/\S+$/;

/* Mientras la solicitud está pendiente, la ubicación puede esperar al docente: la URL de una clase
   virtual, o su dirección si la presencial es en su lugar. Al aceptarla ya tiene que estar. Una
   dirección o URL que se indica tiene que tener forma de tal. */
export const ubicacionSegunModalidad = (fila: {
    presencial: boolean | null;
    ubicacion: string | null;
    estado: 'pendiente' | 'aceptada' | 'rechazada' | 'cancelada' | 'cerrada' | 'retirada' | null;
}): readonly Problem[] => {
    if (fila.presencial === null || fila.estado === null) return [];
    const falta = fila.presencial ? 'ubicacion.presencialRequiereDireccion' : 'ubicacion.virtualRequiereUrl';
    if (fila.ubicacion === null) return fila.estado === 'aceptada' ? [problem('ubicacion', falta, 'regular')] : [];
    if (fila.presencial) {
        return fila.ubicacion.trim() ? [] : [problem('ubicacion', falta, 'regular')];
    }
    return FORMA_DE_URL.test(fila.ubicacion)
        ? [] : [problem('ubicacion', 'ubicacion.virtualRequiereUrl', 'regular')];
};

// Las horas son HH:MM con ceros a la izquierda, así que se comparan como texto.
export const horaFinPosterior = (fila: {hora_inicio: string | null, hora_fin: string | null}): readonly Problem[] =>
    fila.hora_inicio === null || fila.hora_fin === null || fila.hora_fin > fila.hora_inicio
        ? [] : [problem('hora_fin', 'hora.finPosteriorAlInicio', 'regular')];

/* Se comparan como instantes, no como texto: el servidor los escribe en UTC con Z, pero leídos de
   la base vienen con el desplazamiento de la sesión y con microsegundos. `creada` la genera el
   servidor y no es escribible: en una fila que llega por la API no viene, y entonces no hay contra
   qué comparar (`== null` cubre el ausente y el null). Una fila ya guardada la trae entera. */
export const cierrePosterior = (fila: {creada?: string | null, fecha_cierre: string | null}): readonly Problem[] =>
    fila.creada == null || fila.fecha_cierre === null || Date.parse(fila.fecha_cierre) >= Date.parse(fila.creada)
        ? [] : [problem('fecha_cierre', 'solicitud.cierreAnteriorACreacion', 'regular')];

// abierta ⇔ sin fecha de cierre
export const cierreSegunEstado = (fila: {estado: 'abierta' | 'aceptada' | 'rechazada' | 'retirada' | null, fecha_cierre: string | null}): readonly Problem[] =>
    fila.estado === null || (fila.estado === 'abierta') === (fila.fecha_cierre === null)
        ? [] : [problem('fecha_cierre', 'solicitud.cierreSegunEstado', 'regular')];

/* una clase rechazada, cancelada o retirada dice por qué (causa_cierre); una que sigue, o que
   terminó sola (cerrada), no tiene causa */
const estadosConCausa = new Set(['rechazada', 'cancelada', 'retirada']);
export const causaSegunEstado = (fila: {estado: 'pendiente' | 'aceptada' | 'rechazada' | 'cancelada' | 'cerrada' | 'retirada' | null,
    causa_cierre: 'docente' | 'sin_alumnos' | 'bajas' | 'choque' | null}): readonly Problem[] =>
    fila.estado === null || estadosConCausa.has(fila.estado) === (fila.causa_cierre !== null)
        ? [] : [problem('causa_cierre', 'clase.causaSegunEstado', 'regular')];

// quien envió la solicitud de amistad es uno de los dos integrantes del par
export const enviadaPorIntegrante = (fila: {alumno_a: string | null, alumno_b: string | null, enviada_por: string | null}): readonly Problem[] =>
    fila.enviada_por === null || fila.enviada_por === fila.alumno_a || fila.enviada_por === fila.alumno_b
        ? [] : [problem('enviada_por', 'amistad.enviadaPorIntegrante', 'regular')];

/* Una cancelación nombra una ocurrencia de su regla: cae el mismo día de la semana que fecha_inicio
   (un múltiplo de 7 días después). Que respete el intervalo y las repeticiones depende de la fila
   de la regla, así que lo controla la app. */
const DIA_MS = 24 * 60 * 60 * 1000;
export const fechaEsOcurrencia = (fila: {fecha_inicio: string | null, fecha: string | null}): readonly Problem[] => {
    if (fila.fecha_inicio === null || fila.fecha === null) return [];
    const dias = (Date.parse(`${fila.fecha}T00:00:00Z`) - Date.parse(`${fila.fecha_inicio}T00:00:00Z`)) / DIA_MS;
    return dias >= 0 && dias % 7 === 0 ? [] : [problem('fecha', 'cancelacion.noEsOcurrencia', 'regular')];
};

/* Un aviso de ausencia nombra las fechas a las que falta el alumno, y uno de repetición sin alumnos
   la fecha cancelada (desde = hasta); los de baja y choque son de la clase entera, sin fechas.
   Las fechas son YYYY-MM-DD, así que se comparan como texto. */
export const fechasSegunMotivo = (fila: {
    motivo: 'baja' | 'choque' | 'ausencia' | 'sin_alumnos' | 'aceptacion' | 'cancelacion' | 'cancelacion_puntual' | 'asistencia' | 'solicitud' | null;
    desde: string | null; hasta: string | null;
}): readonly Problem[] => {
    if (fila.motivo === null) return [];
    const conFechas = fila.motivo === 'ausencia' || fila.motivo === 'sin_alumnos' || fila.motivo === 'cancelacion_puntual' || fila.motivo === 'asistencia';
    if (conFechas !== (fila.desde !== null) || conFechas !== (fila.hasta !== null)) {
        return [problem('desde', 'aviso.fechasSegunMotivo', 'regular')];
    }
    return fila.desde === null || fila.hasta === null || fila.hasta >= fila.desde
        ? [] : [problem('hasta', 'aviso.hastaNoAnterior', 'regular')];
};

/* Nadie nació en el futuro. "Hoy" es el de la zona de los usuarios (value-types.ts), no el del
   servidor; las fechas YYYY-MM-DD se comparan como texto. */
const hoyEnLaZona = (): string => new Intl.DateTimeFormat('en-CA', {timeZone: zonaHoraria}).format(new Date());
export const fechaNacimientoPasada = (fila: {fecha_nacimiento: string | null}): readonly Problem[] =>
    fila.fecha_nacimiento === null || fila.fecha_nacimiento <= hoyEnLaZona()
        ? [] : [problem('fecha_nacimiento', 'usuario.fechaNacimientoFutura', 'regular')];

export const validadores = {fechaNacimientoPasada, rolAlumno, rolDocente, amistadOrdenada, enviadaPorIntegrante, ubicacionSegunModalidad,
    horaFinPosterior, cierrePosterior, cierreSegunEstado, causaSegunEstado, fechaEsOcurrencia, fechasSegunMotivo};
