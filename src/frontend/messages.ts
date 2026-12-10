import type {Problem} from 'system-definition';
import type {EntityInputColumn} from '../backend/browser-contract.js';

const typeNames: Readonly<Record<string, string>> = {
    text: 'texto',
    integer: 'un número entero',
    posInteger: 'un número entero mayor que 0',
    intervaloSemanas: 'una frecuencia válida en semanas',
    regularidad: 'una opción de la lista',
    cuatrimestre: 'una opción de la lista',
    boolean: 'verdadero o falso',
    password: 'una contraseña válida',
    email: 'un email válido, como nombre@dominio.com',
    fecha: 'una fecha válida',
};

const messages: Readonly<Record<string, (details: Problem['details']) => string>> = {
    'field.required': () => 'Este campo es obligatorio.',
    'field.notOfItsType': ({type}) => `Debe ser ${typeNames[type ?? ''] ?? 'un valor válido'}.`,
    'record.notAnObject': () => 'Los datos enviados no son válidos.',
    'ubicacion.presencialRequiereDireccion': () => 'Indicá una dirección para la clase presencial.',
    'clase.causaSegunEstado': () => 'Una clase rechazada, cancelada o retirada lleva causa; una que sigue o terminó, no.',
    'ubicacion.virtualRequiereUrl': () => 'El docente debe agregar la URL antes de aceptar una clase virtual.',
    'usuario.fechaNacimientoFutura': () => 'La fecha de nacimiento no puede ser posterior a hoy.',
};

export function messageOf(problem: Problem, constraints?: EntityInputColumn['constraints']): string {
    if (problem.messageKey === 'field.notOfItsType' && constraints?.options?.length) {
        return `Elegí una de estas opciones: ${constraints.options.join(', ')}.`;
    }
    return messages[problem.messageKey]?.(problem.details) ??
        (/^[\w.]+$/.test(problem.messageKey) ? 'El valor no es válido.' : problem.messageKey);
}
