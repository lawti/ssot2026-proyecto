/* Los datos personales de cada cuenta, en un solo lugar y derivados del SSOT: los campos escribibles
   del usuario y del perfil de su rol, menos los que no son datos de la persona:
   - el nombre de usuario (con lo que entra) y la contraseña;
   - lo que fija el servidor (el rol y el id que el subtipo hereda);
   - la disponibilidad, que es la agenda del docente, no un dato sobre él.
   Los usa Mis datos (perfil.ts) para saber qué se corrige, y la eliminación de cuentas
   (account-deletion.ts) para saber qué se borra: un dato personal nuevo en el SSOT entra en los dos. */

import {completeEntity, type EntityInfo} from 'system-definition';
import {authenticationEntity, myContext, myEntities} from './system.js';
import {allowedFields} from './column-security.js';
import type {RolRegistrable} from './browser-contract.js';

export type Entidad = EntityInfo<typeof myContext>;
export type Campo = Entidad['fields'][string];

export const usuarios = completeEntity(myContext, myEntities[authenticationEntity]);
// la jerarquía disjunta: cada rol con datos de perfil, con la entidad de su subtipo
export const subtipos = {
    alumno: completeEntity(myContext, myEntities.alumnos),
    docente: completeEntity(myContext, myEntities.docentes),
} satisfies Record<RolRegistrable, Entidad>;
export const esRolRegistrable = (rol: unknown): rol is RolRegistrable => typeof rol === 'string' && Object.hasOwn(subtipos, rol);

export const escribibles = (entity: Entidad): Campo[] => Object.values(allowedFields(entity, 'write'));

/** Los datos personales de una entidad (el usuario o el subtipo de un rol). */
export const datosPersonales = (entity: Entidad): Campo[] => escribibles(entity).filter(field =>
    field.transform !== 'username' && field.transform !== 'password' &&
    field.name !== 'rol' && field.name !== 'id' && field.type !== 'disponibilidad');

/* Al eliminar una cuenta, sus datos personales se borran: los opcionales quedan vacíos y los
   obligatorios toman un valor que no identifica a nadie (el historial muestra "Cuenta eliminada"). */
const anonimos: Readonly<Record<string, string>> = {nombre: 'Cuenta', apellido: 'eliminada'};

/** Lo que queda en cada dato personal de una cuenta eliminada, por nombre de campo. */
export function valoresAnonimos(entity: Entidad): Record<string, string | null> {
    return Object.fromEntries(datosPersonales(entity).map(field => {
        if (field.nullable) return [field.name, null];
        const anonimo = anonimos[field.name];
        if (anonimo === undefined) {
            throw new Error(`El dato personal obligatorio ${entity.name}.${field.name} no tiene valor para una cuenta eliminada (datos-personales.ts).`);
        }
        return [field.name, anonimo];
    }));
}
// se verifica al arrancar: un dato personal obligatorio nuevo en el SSOT no puede quedar sin borrar
for (const entity of [usuarios, ...Object.values(subtipos)]) valoresAnonimos(entity);
