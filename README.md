# Tienda sin conexión (PWA)

Aplicación web instalable que hace pedidos al servidor de una tienda. Si el teléfono se queda sin internet, el pedido se guarda en el dispositivo y se envía solo cuando vuelve la conexión. El servidor tiene la última palabra sobre las existencias, así que un pedido hecho sin conexión todavía puede rechazarse al sincronizar.

```mermaid
sequenceDiagram
  participant App as PWA (navegador)
  participant SW as Service worker
  participant S as Servidor
  App->>SW: Abrir la app
  SW-->>App: Página desde la caché si no hay red
  App->>App: Guardar pedido con su clave (PENDIENTE)
  App->>S: POST /api/pedidos + Idempotency-Key
  alt Hay conexión
    S-->>App: 201 CONFIRMADO o 409 SIN STOCK
  else Sin conexión
    App->>App: Se queda PENDIENTE y reintenta al volver la red
  end
```

## Qué la hace distribuida

- **Dos lados con estado propio.** El teléfono guarda sus pedidos y la última copia del catálogo. El servidor guarda el inventario real. Mientras no hay red, cada lado avanza por su cuenta.
- **Consistencia eventual.** Al reconectar, la app manda los pedidos pendientes en orden y el servidor decide si había existencias. La lista de la app se actualiza con lo que respondió el servidor.
- **Idempotencia.** Cada pedido nace con una clave única. Si la conexión se corta a mitad del envío y la app reintenta, el servidor reconoce la clave y devuelve el mismo pedido en lugar de descontar otra vez.
- **Exclusión mutua.** El servidor descuenta el inventario dentro de una sección crítica protegida con un semáforo.

## Cómo correrlo

Requisito: Node.js 18 o más reciente. No hay dependencias externas.

```bash
npm start
```

Abre **http://127.0.0.1:8080**. En PowerShell, si aparece el error de "ejecución de scripts deshabilitada", usa `npm.cmd start`.

Para probar sin conexión: abre las herramientas de desarrollador (F12), ve a **Network**, elige **Offline** y haz un pedido. Recarga la página: la app sigue abriendo y el pedido aparece como pendiente. Vuelve a **No throttling** y en unos segundos el pedido se envía solo. En el celular se prueba igual con el modo avión.

El service worker solo funciona en `localhost` o en una dirección `https://`. Por eso la app se puede instalar en Cloud Run, Azure App Service y ECS Express Mode, pero no en una dirección `http://` sin certificado.

### Con Docker

```bash
docker build -t tienda-pwa .
docker run -p 8080:8080 tienda-pwa
```

## API

| Método y ruta | Qué hace |
|---|---|
| `GET /salud` | Estado del servidor |
| `GET /api/productos` | Productos con precio y existencias |
| `POST /api/pedidos` | Crea un pedido. Requiere la cabecera `Idempotency-Key`. Cuerpo: `{"producto":"peras","cantidad":2,"cliente":"Ana"}` |
| `GET /api/pedidos?cliente=Ana` | Últimos pedidos, filtrados por cliente si se indica |
| `POST /api/reabastecer` | Regresa las existencias a sus valores iniciales |

| Código | Significado |
|---|---|
| 201 | Pedido confirmado |
| 409 | Sin existencias suficientes |
| 400 | Falta la clave o los datos son inválidos |

## Estructura

| Ruta | Contenido |
|---|---|
| `servidor.js` | API y archivos estáticos |
| `public/app.js` | Catálogo, pedidos y cola de envío sin conexión |
| `public/sw.js` | Service worker: guarda la app en caché y la abre sin red |
| `public/pwa.js` | Botón de instalar y estado de la app |
| `public/manifest.webmanifest` | Nombre, iconos y colores de la app instalada |
| `src/` | Semáforo e inventario |

## Despliegue en la nube

La app lee el puerto de la variable `PORT` y escucha en `0.0.0.0`, que es lo que piden las tres nubes. Todo se guarda en memoria, así que en cada nube debe correr **una sola instancia**. Si hubiera dos, cada una tendría su propio inventario.

### Google Cloud: Cloud Run

En la consola de Google Cloud abre Cloud Shell (el icono `>_` de arriba) y corre:

```bash
git clone https://github.com/ErickEfren/almacen-pwa
cd almacen-pwa
gcloud run deploy almacen-pwa --source . --region us-central1 --allow-unauthenticated --max-instances 1
```

Si pregunta si habilita APIs o crea el repositorio de Artifact Registry, responde `y`. Cloud Run construye la imagen con el `Dockerfile` y al final imprime la dirección `https://almacen-pwa-....run.app`.

### Azure: App Service

En el portal de Azure abre Cloud Shell (Bash) y corre:

```bash
git clone https://github.com/ErickEfren/almacen-pwa
cd almacen-pwa
az webapp up --name almacen-pwa-rbee --runtime "NODE:24-lts" --sku F1 --location centralus
```

App Service ejecuta `npm start`, le pasa el puerto en `PORT` y publica la app en `https://almacen-pwa-rbee.azurewebsites.net`. El nombre tiene que ser único en todo Azure: si ya existe, cámbiale el sufijo. El plan F1 es gratuito y corre una sola instancia.

También se puede hacer desde el portal: **Crear un recurso → Aplicación web**, con Publicar: Código, Pila: Node 24 LTS, Sistema operativo: Linux y Plan: Gratis F1. Luego, en **Centro de implementación**, conectas GitHub y eliges este repositorio y la rama `main`.

### AWS

App Runner ya no acepta cuentas nuevas desde el 30 de abril de 2026. Quedan estas dos opciones.

**Opción A: ECS Express Mode (con HTTPS).** En la consola de AWS abre CloudShell y sube la imagen a ECR:

```bash
git clone https://github.com/ErickEfren/almacen-pwa
cd almacen-pwa
REGION=us-east-1
CUENTA=$(aws sts get-caller-identity --query Account --output text)
IMAGEN=$CUENTA.dkr.ecr.$REGION.amazonaws.com/almacen-pwa:latest
aws ecr create-repository --repository-name almacen-pwa --region $REGION
aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin $CUENTA.dkr.ecr.$REGION.amazonaws.com
docker build -t $IMAGEN .
docker push $IMAGEN
echo $IMAGEN
```

Después ve a **Amazon ECS → Express mode → Create** y configura así:

- **Image URI:** la que imprimió el último comando.
- **Roles:** deja que la consola cree el *task execution role* y el *infrastructure role*.
- **Container port:** `8080`.
- **Health check path:** `/salud`.
- **Tareas:** mínimo 1 y máximo 1.

Al terminar, la consola muestra una dirección `https://....ecs.us-east-1.on.aws/`. El balanceador y Fargate cobran por hora, así que borra el servicio cuando ya no lo uses.

**Opción B: Elastic Beanstalk (sin Docker).** Crea un ZIP del proyecto con `git archive -o app.zip HEAD`. En **Elastic Beanstalk → Create application**, elige la plataforma **Node.js**, sube el ZIP y en *Presets* elige **Single instance**. Beanstalk ejecuta `npm start` y le pasa el puerto en `PORT`.

En esta opción la página queda en `http://`, sin HTTPS. El navegador no registra el service worker sin HTTPS, así que la app no se puede instalar ni funciona sin conexión. Para la PWA usa la opción A.


## Limitaciones

El servidor guarda todo en memoria y al reiniciarse vuelve a sus existencias iniciales. Los pedidos pendientes viven en el `localStorage` del navegador: si se borran los datos del sitio antes de reconectar, se pierden. No hay autenticación.
