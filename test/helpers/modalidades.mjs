/* La consulta de modalidadesDe (modalidades.ts): qué ofrece el docente y su dirección, una fila por
   modalidad. Para los tests que simulan la base. */

export const esConsultaModalidades = sql => sql.includes('LEFT JOIN "ssot"."modalidades" AS ofrecida');

/** La respuesta de esa consulta: de entrada, un docente que ofrece todas. La zona, si no se dice,
    acompaña a la dirección. */
export const filasModalidades = (direccion = null, modalidades = ['en_su_lugar', 'a_domicilio', 'virtual'],
    zona = direccion === null ? null : 'Palermo, CABA') => ({
    rows: modalidades.map(modalidad => ({modalidad, direccion, zona})),
    rowCount: modalidades.length,
});
