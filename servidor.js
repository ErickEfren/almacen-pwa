const http = require('http');
const fs = require('fs');
const path = require('path');
const { Inventory } = require('./src/inventory');
const { Semaphore } = require('./src/semaphore');

const HOST = process.env.HOST || '0.0.0.0';
const PUERTO = Number(process.env.PORT || 8080);
const PUBLICO = path.join(__dirname, 'public');

const PRODUCTOS = [
  { id: 'manzanas', nombre: 'Manzanas', precio: 12 },
  { id: 'peras', nombre: 'Peras', precio: 15 },
  { id: 'bananas', nombre: 'Bananas', precio: 9 },
];
const STOCK_INICIAL = { manzanas: 10, peras: 8, bananas: 12 };

const inventario = new Inventory(STOCK_INICIAL);
const mutex = new Semaphore('inventario', 1);
const pedidos = [];
const porClave = new Map();
let contador = 0;

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

class ErrorHttp extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

function enviarJson(res, status, cuerpo) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(cuerpo));
}

function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    let datos = '';
    req.on('data', (fragmento) => {
      datos += fragmento;
      if (datos.length > 100000) reject(new ErrorHttp(413, 'el cuerpo es demasiado grande'));
    });
    req.on('end', () => resolve(datos));
    req.on('error', reject);
  });
}

function leerJson(texto) {
  try {
    const datos = JSON.parse(texto || '{}');
    if (datos && typeof datos === 'object' && !Array.isArray(datos)) return datos;
  } catch {}
  throw new ErrorHttp(400, 'el cuerpo debe ser un objeto JSON');
}

function productosConStock() {
  const { stock } = inventario.snapshot();
  return PRODUCTOS.map(p => ({ ...p, stock: stock[p.id] ?? 0 }));
}

async function crearPedido(req) {
  const clave = req.headers['idempotency-key'];
  if (typeof clave !== 'string' || clave.length < 8 || clave.length > 100) {
    throw new ErrorHttp(400, 'se requiere la cabecera Idempotency-Key');
  }
  const { producto, cantidad, cliente = 'anonimo', creadoEn } = leerJson(await leerCuerpo(req));
  const info = PRODUCTOS.find(p => p.id === producto);
  if (!info) throw new ErrorHttp(404, `producto desconocido: ${producto}`);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 1000) throw new ErrorHttp(400, 'cantidad debe ser un entero entre 1 y 1000');
  if (typeof cliente !== 'string' || cliente.length > 40) throw new ErrorHttp(400, 'cliente debe ser un texto de hasta 40 caracteres');

  if (porClave.has(clave)) {
    const previo = porClave.get(clave);
    return { status: previo.estado === 'CONFIRMADO' ? 201 : 409, cuerpo: { pedido: previo, repetido: true } };
  }

  mutex.tryWait({ id: clave });
  let resultado;
  try {
    resultado = inventario.processOrder({ product: producto, qty: cantidad });
  } finally {
    mutex.signal();
  }

  const pedido = {
    id: `P-${++contador}`,
    producto,
    nombre: info.nombre,
    cantidad,
    cliente,
    monto: info.precio * cantidad,
    estado: resultado.fulfilled ? 'CONFIRMADO' : 'RECHAZADO_SIN_STOCK',
    restante: resultado.remaining,
    creadoEn: typeof creadoEn === 'string' ? creadoEn : null,
    recibidoEn: new Date().toISOString(),
  };
  pedidos.unshift(pedido);
  if (pedidos.length > 200) pedidos.pop();
  porClave.set(clave, pedido);
  return { status: resultado.fulfilled ? 201 : 409, cuerpo: { pedido } };
}

function servirArchivo(res, nombre) {
  const ruta = path.normalize(path.join(PUBLICO, nombre));
  if (!ruta.startsWith(PUBLICO) || !fs.existsSync(ruta) || fs.statSync(ruta).isDirectory()) {
    return enviarJson(res, 404, { error: 'archivo no encontrado' });
  }
  const headers = { 'content-type': TIPOS[path.extname(ruta)] || 'application/octet-stream' };
  if (nombre === 'sw.js') {
    headers['cache-control'] = 'no-cache';
    headers['service-worker-allowed'] = '/';
  }
  res.writeHead(200, headers);
  fs.createReadStream(ruta).pipe(res);
}

const servidor = http.createServer(async (req, res) => {
  const inicio = Date.now();
  const url = new URL(req.url, 'http://localhost');
  const ruta = url.pathname.replace(/(.)\/+$/, '$1');
  try {
    if (req.method === 'GET' && ruta === '/salud') enviarJson(res, 200, { estado: 'ok' });
    else if (req.method === 'GET' && ruta === '/api/productos') enviarJson(res, 200, { productos: productosConStock(), hora: new Date().toISOString() });
    else if (req.method === 'POST' && ruta === '/api/pedidos') {
      const { status, cuerpo } = await crearPedido(req);
      enviarJson(res, status, cuerpo);
    } else if (req.method === 'POST' && ruta === '/api/reabastecer') {
      for (const [id, cantidad] of Object.entries(STOCK_INICIAL)) inventario.stock[id] = cantidad;
      enviarJson(res, 200, { productos: productosConStock() });
    } else if (req.method === 'GET' && ruta === '/api/pedidos') {
      const cliente = url.searchParams.get('cliente');
      enviarJson(res, 200, { pedidos: (cliente ? pedidos.filter(p => p.cliente === cliente) : pedidos).slice(0, 50) });
    } else if (req.method === 'GET') servirArchivo(res, ruta === '/' ? 'index.html' : ruta.slice(1));
    else enviarJson(res, 405, { error: 'metodo no permitido' });
  } catch (err) {
    if (err instanceof ErrorHttp) enviarJson(res, err.status, { error: err.message });
    else {
      console.error(err);
      enviarJson(res, 500, { error: 'error interno del servidor' });
    }
  }
  if (ruta.startsWith('/api')) console.log(`${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - inicio}ms)`);
});

servidor.listen(PUERTO, HOST, () => console.log(`Tienda PWA escuchando en http://${HOST}:${PUERTO}`));

function detener() {
  servidor.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', detener);
process.on('SIGTERM', detener);
