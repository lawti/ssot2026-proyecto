export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
}

/** El texto de una línea de estado; si la búsqueda no encontró nada, se ve como estado vacío: centrado
    y atenuado (#61). Cualquier otro texto le saca ese aspecto. */
export function mostrarEstado(estado: HTMLElement, texto: string, sinResultados = false): void {
    estado.textContent = texto;
    estado.classList.toggle('sin-resultados', sinResultados);
}
