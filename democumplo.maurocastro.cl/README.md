# democumplo.maurocastro.cl — demo interactiva del desafío

Sitio estático que presenta el desafío técnico DevOps y permite **encender y apagar el
entorno staging en AWS** desde el navegador, con el progreso en vivo.

Publicado en: <https://democumplo.maurocastro.cl>

## Secciones

| Sección | Contenido |
| --- | --- |
| En vivo | Botones Desplegar / Detener (con PIN), etapas del workflow, eventos de Pulumi en vivo y URL final del ALB |
| Temario | Las 5 fases del desafío: lo exigido, los extras y enlaces al código |
| Arquitectura | Diagrama interactivo de tráfico y despliegue |
| Servicios AWS | Los servicios usados, agrupados, con los que cobran por hora |
| Decisiones | Cada decisión técnica con su alternativa descartada y el commit que la respalda |
| Timeline | Hitos del proceso, en vista horizontal o vertical |
| Lecciones | Los errores que solo aparecieron al desplegar en AWS real |

## Estructura

```
democumplo.maurocastro.cl/
├── index.html
├── assets/
│   ├── css/styles.css
│   ├── js/data.js        contenido (commits, decisiones, hitos, servicios): se edita aquí
│   ├── js/app.js         interacción y animaciones (GSAP + ScrollTrigger)
│   ├── js/live.js        panel "En vivo"
│   └── vendor/           GSAP 3.15.1 y squarechip/timeline, servidos localmente (sin CDN)
├── api/
│   ├── demo.php          API de control (PHP ≥ 8.1)
│   └── .htaccess         solo expone demo.php
└── config.example.php    plantilla de la configuración privada (no se publica)
```

## Cómo funciona el panel "En vivo"

```
Página ──PIN──▶ api/demo.php ──▶ GitHub API: dispara .github/workflows/demo-control.yml (up | down)
                      │                       y consulta si hay una ejecución en curso
                      └────────▶ Pulumi API: recursos del stack, URL del ALB y eventos en vivo
```

- **Validaciones en el servidor:** no inicia un segundo despliegue si ya hay uno en curso o la
  solución está en línea (`409`), y no detiene si no hay recursos en AWS (`409`).
- **Seguridad:** los tokens viven en un `config.php` fuera de la carpeta pública; el PIN se
  guarda como `sha256(sal + PIN)` y se compara en tiempo constante; 5 intentos fallidos
  bloquean la IP durante 15 minutos; `.htaccess` impide leer cualquier otro archivo de `api/`.
- **Credenciales AWS:** el workflow usa OIDC (`GitHubDeployRole-staging`); el sitio nunca
  tiene acceso directo a AWS.

## Configuración (una vez)

1. Copia `config.example.php` a `/home/<usuario>/democontrol/config.php` (fuera de
   `public_html`) con permisos `0600`, y completa los valores.
2. Calcula el hash del PIN con PowerShell (reemplaza `<SAL>` por tu `pin_salt`):

   ```powershell
   $s=Read-Host 'PIN' -AsSecureString; $p=[Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)); (([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes('<SAL>'+$p))) | ForEach-Object { $_.ToString('x2') }) -join ''
   ```

3. Publica el contenido de esta carpeta (sin `config.example.php` ni este README) en la raíz
   del subdominio.

## Publicar cambios

- El servidor cachea CSS y JS durante 7 días: al cambiar un recurso, sube la versión
  `?v=N` en `index.html` (cache busting).
- Las animaciones respetan `prefers-reduced-motion`; el botón "Animaciones" de la barra
  permite activarlas o desactivarlas manualmente.
