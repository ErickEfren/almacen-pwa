const $ = (id) => document.getElementById(id);
const CLAVE_PEDIDOS = 'tienda.pedidos';
const CLAVE_PRODUCTOS = 'tienda.productos';
const CLAVE_CLIENTE = 'tienda.cliente';
let productos = [];
let sincronizando = false;

function escapar(texto) {
  return String(texto).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function nuevaClave() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

function leer(clave, porDefecto) {
  try {
    const valor = localStorage.getItem(clave);
    return valor ? JSON.parse(valor) : porDefecto;
  } catch {
    return porDefecto;
  }
}

function guardar(clave, valor) {
  try {
    localStorage.setItem(clave, JSON.stringify(valor));
  } catch {}
}

function misPedidos() {
  return leer(CLAVE_PEDIDOS, []);
}

function hora(iso) {
  return iso ? new Date(iso).toLocaleString() : '—';
}

function pintarConexion() {
  const enLinea = navigator.onLine;
  $('conexion').textContent = enLinea ? 'Con conexión' : 'Sin conexión';
  $('conexion').className = `pill conexion ${enLinea ? 'ok' : 'sin'}`;
}

function pintarProductos(origen) {
  $('productos').innerHTML = productos.length
    ? productos.map((p) => `<div class="producto"><span>${escapar(p.nombre)} <small>${p.precio} MXN</small></span><span><strong>${p.stock}</strong> <small>disponibles</small></span></div>`).join('')
    : '<p class="vacio">No hay datos de productos todavía.</p>';
  $('notaProductos').textContent = origen;
  const actual = $('producto').value;
  $('producto').innerHTML = productos.map((p) => `<option value="${escapar(p.id)}">${escapar(p.nombre)}</option>`).join('');
  if (productos.some((p) => p.id === actual)) $('producto').value = actual;
}

function pintarPedidos() {
  const lista = misPedidos();
  const pendientes = lista.filter((p) => p.estado === 'PENDIENTE').length;
  $('resumenCola').textContent = pendientes
    ? `${pendientes} pedido${pendientes === 1 ? '' : 's'} esperando conexión`
    : 'No hay pedidos pendientes de enviar';
  $('sincronizar').hidden = pendientes === 0;
  if (lista.length === 0) {
    $('pedidos').innerHTML = '<p class="vacio">Todavía no has hecho pedidos desde este dispositivo.</p>';
    return;
  }
  const filas = lista.map((p) => `<tr>
    <td>${escapar(hora(p.creadoEn))}</td>
    <td>${escapar(p.idServidor || '—')}</td>
    <td>${p.cantidad} × ${escapar(p.nombre)}</td>
    <td class="estado ${p.estado}">${escapar(p.estado.replace(/_/g, ' '))}</td>
    <td>${escapar(p.detalle || '')}</td>
  </tr>`).join('');
  $('pedidos').innerHTML = `<table><thead><tr><th>Hecho</th><th>Pedido</th><th>Producto</th><th>Estado</th><th>Detalle</th></tr></thead><tbody>${filas}</tbody></table>`;
}

async function cargarProductos() {
  try {
    const r = await fetch('/api/productos', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(String(r.status));
    const datos = await r.json();
    productos = datos.productos;
    guardar(CLAVE_PRODUCTOS, { productos, hora: datos.hora });
    pintarProductos('Existencias en vivo del servidor.');
  } catch {
    const guardado = leer(CLAVE_PRODUCTOS, null);
    if (guardado) {
      productos = guardado.productos;
      pintarProductos(`Sin conexión: existencias guardadas el ${hora(guardado.hora)}. Pueden haber cambiado.`);
    } else {
      pintarProductos('Sin conexión y sin datos guardados.');
    }
  }
}

function actualizarPedido(clave, cambios) {
  const lista = misPedidos().map((p) => (p.clave === clave ? { ...p, ...cambios } : p));
  guardar(CLAVE_PEDIDOS, lista);
}

async function enviar(pedido) {
  let r;
  try {
    r = await fetch('/api/pedidos', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': pedido.clave },
      body: JSON.stringify({ producto: pedido.producto, cantidad: pedido.cantidad, cliente: pedido.cliente, creadoEn: pedido.creadoEn }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return false;
  }
  if (r.status >= 500) return false;
  const datos = await r.json().catch(() => ({}));
  if (r.status === 201 || r.status === 409) {
    const p = datos.pedido;
    actualizarPedido(pedido.clave, {
      estado: p.estado,
      idServidor: p.id,
      detalle: p.estado === 'CONFIRMADO'
        ? `Total ${p.monto} MXN, quedan ${p.restante}${datos.repetido ? ' (el servidor ya lo tenía)' : ''}`
        : `Solo quedaban ${p.restante}`,
    });
  } else {
    actualizarPedido(pedido.clave, { estado: 'ERROR', detalle: datos.error || `código ${r.status}` });
  }
  return true;
}

async function sincronizar() {
  if (sincronizando) return;
  sincronizando = true;
  try {
    for (const pedido of misPedidos().filter((p) => p.estado === 'PENDIENTE')) {
      const llego = await enviar(pedido);
      if (!llego) break;
    }
  } finally {
    sincronizando = false;
    pintarPedidos();
  }
  if (navigator.onLine) cargarProductos();
}

$('formulario').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const producto = productos.find((p) => p.id === $('producto').value);
  if (!producto) return;
  const cliente = $('cliente').value.trim() || 'anonimo';
  guardar(CLAVE_CLIENTE, cliente);
  const pedido = {
    clave: nuevaClave(),
    producto: producto.id,
    nombre: producto.nombre,
    cantidad: Number($('cantidad').value),
    cliente,
    creadoEn: new Date().toISOString(),
    estado: 'PENDIENTE',
    detalle: 'Guardado en este dispositivo',
  };
  guardar(CLAVE_PEDIDOS, [pedido, ...misPedidos()].slice(0, 100));
  pintarPedidos();
  $('enviar').disabled = true;
  await sincronizar();
  $('enviar').disabled = false;
  const final = misPedidos().find((p) => p.clave === pedido.clave);
  $('resultado').textContent = final.estado === 'PENDIENTE'
    ? 'No hay conexión con el servidor. El pedido quedó guardado y se enviará en cuanto vuelva la conexión.'
    : `Pedido ${final.idServidor}: ${final.estado.replace(/_/g, ' ').toLowerCase()}. ${final.detalle}.`;
});

$('sincronizar').addEventListener('click', sincronizar);
$('reabastecer').addEventListener('click', async () => {
  try {
    await fetch('/api/reabastecer', { method: 'POST', signal: AbortSignal.timeout(5000) });
  } catch {}
  cargarProductos();
});
window.addEventListener('online', () => { pintarConexion(); sincronizar(); });
window.addEventListener('offline', pintarConexion);

$('cliente').value = leer(CLAVE_CLIENTE, '');
pintarConexion();
pintarPedidos();
cargarProductos().then(sincronizar);
setInterval(() => {
  if (misPedidos().some((p) => p.estado === 'PENDIENTE')) sincronizar();
  else if (navigator.onLine) cargarProductos();
}, 5000);
