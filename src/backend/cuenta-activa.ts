/* Una cuenta eliminada (el campo eliminada del usuario, en el SSOT; la elimina account-deletion.ts)
   no existe para el resto de la app: no inicia sesión, no aparece en búsquedas ni en listados. Esa
   regla se escribe acá y en ningún otro lado: cada consulta que junta usuarios usa sqlCuentaActiva,
   y cada sesión o login que ya leyó la fila usa cuentaActiva. Así una consulta nueva no se la olvida.
   El historial sí la muestra, anonimizada ("Cuenta eliminada"): Mis clases y los avisos de clases
   siguen nombrando al docente de una clase que se canceló porque eliminó su cuenta. */

import {authenticationEntity} from './system.js';
import {entitySql} from './entity-sql.js';
import type {StoredRow} from './api-contract.js';

const usuarios = entitySql(authenticationEntity);

/** La condición SQL de cuenta activa, sobre el usuario con ese alias (sin alias, la tabla sola). */
export const sqlCuentaActiva = (alias?: string): string =>
    `${alias ? `${alias}.` : ''}${usuarios.column('eliminada')} IS NOT TRUE`;

/** Lo mismo, sobre una fila de usuario ya leída. */
export const cuentaActiva = (usuario: Pick<StoredRow<typeof authenticationEntity>, 'eliminada'>): boolean =>
    usuario.eliminada !== true;
