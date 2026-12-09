<?php
/**
 * API de control de la demo: encender / apagar staging en AWS.
 *
 *   GET  demo.php?op=status[&after=<token>]  → estado, etapas, logs, recursos y URL (público)
 *   POST demo.php  {op: "up"|"down", pin}    → dispara el workflow demo-control en GitHub
 *
 * Los secretos (tokens de GitHub y Pulumi, hash del PIN) viven en un archivo FUERA de la
 * carpeta pública: /home/<usuario>/democontrol/config.php. Nunca llegan al navegador.
 */
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');

const LOCK_SECONDS = 90;          // evita doble disparo antes de que GitHub registre la ejecución
const MAX_FAILS = 5;              // intentos de PIN fallidos permitidos…
const FAIL_WINDOW = 900;          // …por IP cada 15 minutos
const BUSY = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];

$baseDir = dirname(__DIR__, 2) . '/democontrol';
$config = @include $baseDir . '/config.php';
if (!is_array($config)) {
    respond(500, ['error' => 'La API no está configurada (falta config.php fuera de la carpeta pública).']);
}

try {
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($method === 'GET' && ($_GET['op'] ?? '') === 'status') {
        respond(200, status($config, (string) ($_GET['after'] ?? '')));
    }
    if ($method === 'POST') {
        $input = json_decode((string) file_get_contents('php://input'), true) ?: [];
        $op = (string) ($input['op'] ?? '');
        if (!in_array($op, ['up', 'down'], true)) {
            respond(400, ['error' => 'Operación no válida.']);
        }
        checkPin($config, $baseDir, (string) ($input['pin'] ?? ''));
        respond(202, dispatch($config, $baseDir, $op));
    }
    respond(405, ['error' => 'Método no permitido.']);
} catch (Throwable $e) {
    // Mensaje genérico: nunca se exponen tokens ni respuestas crudas de terceros.
    error_log('[democontrol] ' . $e->getMessage());
    respond(502, ['error' => 'No se pudo consultar GitHub o Pulumi. Intenta nuevamente.']);
}

/* ============================================================================ Estado */

function status(array $c, string $after): array
{
    $run = latestRun($c);
    $busy = $run !== null && in_array($run['status'], BUSY, true);
    $action = $run !== null && str_ends_with((string) $run['display_title'], 'down') ? 'down' : 'up';

    $stack = pulumiStack($c);
    [$resources, $albUrl] = stackResources($c);

    $state = 'off';
    if ($busy) {
        $state = $action === 'up' ? 'deploying' : 'destroying';
    } elseif ($albUrl !== null && $resources > 0) {
        $state = 'online';
    } elseif ($resources > 0) {
        $state = 'partial';
    }

    $healthy = null;
    if ($state === 'online') {
        $healthy = checkHealth($albUrl);
    }

    // Solo se leen eventos de Pulumi mientras su paso del workflow está en curso: Pulumi
    // reporta en activeUpdate la última actualización aunque no haya ninguna corriendo,
    // y no deben mezclarse eventos de operaciones anteriores.
    $steps = ($run !== null && ($busy || ($run['conclusion'] ?? '') !== '')) ? runSteps($c, (int) $run['id']) : [];
    $pulumiStep = null;
    foreach ($steps as $st) {
        if (in_array($st['name'], ['Desplegar en AWS', 'Eliminar recursos de AWS'], true)) {
            $pulumiStep = $st;
        }
    }
    $updateId = $stack['activeUpdate'];
    $logs = [];
    $next = '';
    if ($busy && $pulumiStep !== null && $pulumiStep['status'] !== 'queued' && $updateId !== '') {
        $knownUpdate = (string) ($_GET['update'] ?? '');
        [$logs, $next] = updateEvents($c, $updateId, $knownUpdate === $updateId ? $after : '');
    }

    return [
        'state' => $state,
        'resources' => $resources,
        'url' => $state === 'online' ? $albUrl : null,
        'healthy' => $healthy,
        'run' => $run === null ? null : [
            'action' => $action,
            'status' => $run['status'],
            'conclusion' => $run['conclusion'],
            'url' => $run['html_url'],
            'startedAt' => $run['run_started_at'] ?? $run['created_at'],
            'updatedAt' => $run['updated_at'],
            'steps' => $steps,
        ],
        'canStart' => !$busy && $state !== 'online',
        'canStop' => !$busy && $resources > 0,
        'logs' => $logs,
        'after' => $next,
        'update' => $logs !== [] || $next !== '' ? $updateId : '',
        'serverTime' => gmdate('c'),
    ];
}

/* ============================================================================ Acciones */

function dispatch(array $c, string $baseDir, string $op): array
{
    $lockFile = $baseDir . '/dispatch.lock';
    $lock = @json_decode((string) @file_get_contents($lockFile), true);
    if (is_array($lock) && time() - (int) $lock['t'] < LOCK_SECONDS) {
        respond(409, ['error' => 'Ya se inició una operación hace unos segundos. Espera a que aparezca su progreso.']);
    }

    $s = status($c, '');
    if ($op === 'up' && !$s['canStart']) {
        $msg = $s['state'] === 'online'
            ? 'La solución ya está en línea en AWS: no se inicia un segundo despliegue.'
            : 'Hay una operación en curso: espera a que termine.';
        respond(409, ['error' => $msg, 'state' => $s['state']]);
    }
    if ($op === 'down' && !$s['canStop']) {
        $msg = in_array($s['state'], ['deploying', 'destroying'], true)
            ? 'Hay una operación en curso: espera a que termine antes de detener.'
            : 'No hay recursos corriendo en AWS: no hay nada que detener.';
        respond(409, ['error' => $msg, 'state' => $s['state']]);
    }

    [$code] = github($c, 'POST', '/actions/workflows/' . rawurlencode($c['workflow']) . '/dispatches', [
        'ref' => 'main',
        'inputs' => ['action' => $op],
    ]);
    if ($code !== 204) {
        throw new RuntimeException("GitHub dispatch respondió HTTP $code");
    }
    file_put_contents($lockFile, json_encode(['t' => time(), 'op' => $op]), LOCK_EX);
    return ['ok' => true, 'op' => $op];
}

/* ============================================================================ PIN */

function checkPin(array $c, string $baseDir, string $pin): void
{
    $file = $baseDir . '/ratelimit.json';
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $data = @json_decode((string) @file_get_contents($file), true) ?: [];
    $now = time();
    $fails = array_values(array_filter($data[$ip] ?? [], fn ($t) => $now - $t < FAIL_WINDOW));

    if (count($fails) >= MAX_FAILS) {
        respond(429, ['error' => 'Demasiados intentos fallidos. Espera 15 minutos.']);
    }
    $expected = (string) ($c['pin_sha256'] ?? '');
    $given = hash('sha256', ($c['pin_salt'] ?? '') . $pin);
    if ($expected === '' || !hash_equals($expected, $given)) {
        $fails[] = $now;
        $data[$ip] = $fails;
        file_put_contents($file, json_encode($data), LOCK_EX);
        usleep(400000); // frena intentos automatizados
        respond(401, ['error' => 'PIN incorrecto.', 'remaining' => MAX_FAILS - count($fails)]);
    }
    unset($data[$ip]);
    file_put_contents($file, json_encode($data), LOCK_EX);
}

/* ============================================================================ GitHub */

function github(array $c, string $method, string $path, ?array $body = null): array
{
    return http($method, 'https://api.github.com/repos/' . $c['github_repo'] . $path, [
        'Authorization: Bearer ' . $c['github_token'],
        'Accept: application/vnd.github+json',
        'X-GitHub-Api-Version: 2022-11-28',
        'User-Agent: democontrol',
    ], $body);
}

function latestRun(array $c): ?array
{
    [$code, $json] = github($c, 'GET', '/actions/workflows/' . rawurlencode($c['workflow']) . '/runs?per_page=1&branch=main');
    if ($code !== 200) {
        throw new RuntimeException("GitHub runs respondió HTTP $code");
    }
    return $json['workflow_runs'][0] ?? null;
}

function runSteps(array $c, int $runId): array
{
    [$code, $json] = github($c, 'GET', "/actions/runs/$runId/jobs");
    if ($code !== 200 || empty($json['jobs'][0]['steps'])) {
        return [];
    }
    $skip = ['Set up job', 'Complete job'];
    $steps = [];
    foreach ($json['jobs'][0]['steps'] as $s) {
        if (in_array($s['name'], $skip, true) || str_starts_with($s['name'], 'Post ')) {
            continue;
        }
        if (($s['conclusion'] ?? '') === 'skipped') {
            continue;
        }
        $steps[] = ['name' => $s['name'], 'status' => $s['status'], 'conclusion' => $s['conclusion']];
    }
    return $steps;
}

/* ============================================================================ Pulumi */

function pulumi(array $c, string $path): array
{
    return http('GET', 'https://api.pulumi.com/api/stacks/' . $c['pulumi_stack'] . $path, [
        'Authorization: token ' . $c['pulumi_token'],
        'Accept: application/vnd.pulumi+8',
        'User-Agent: democontrol',
    ]);
}

function pulumiStack(array $c): array
{
    [$code, $json] = pulumi($c, '');
    if ($code !== 200) {
        throw new RuntimeException("Pulumi stack respondió HTTP $code");
    }
    return ['activeUpdate' => (string) ($json['activeUpdate'] ?? '')];
}

/** Cuenta los recursos de AWS del stack y obtiene la URL del ALB de sus outputs. */
function stackResources(array $c): array
{
    [$code, $json] = pulumi($c, '/export');
    if ($code !== 200) {
        throw new RuntimeException("Pulumi export respondió HTTP $code");
    }
    $count = 0;
    $url = null;
    foreach ($json['deployment']['resources'] ?? [] as $r) {
        $type = (string) ($r['type'] ?? '');
        if ($type === 'pulumi:pulumi:Stack') {
            $url = $r['outputs']['albUrl'] ?? null;
        } elseif (str_starts_with($type, 'aws:')) {
            $count++;
        }
    }
    return [$count, is_string($url) && str_starts_with($url, 'http') ? $url : null];
}

/** Eventos del update en curso, traducidos a mensajes cortos para la animación. */
function updateEvents(array $c, string $updateId, string $after): array
{
    $q = $after !== '' ? '?continuationToken=' . rawurlencode($after) : '';
    [$code, $json] = pulumi($c, '/update/' . rawurlencode($updateId) . '/events' . $q);
    if ($code !== 200) {
        return [[], $after];
    }
    $logs = [];
    foreach ($json['events'] ?? [] as $e) {
        if (isset($e['resourcePreEvent']['metadata'])) {
            $m = $e['resourcePreEvent']['metadata'];
            $verb = ['create' => 'Creando', 'delete' => 'Eliminando', 'update' => 'Actualizando', 'replace' => 'Reemplazando', 'create-replacement' => 'Reemplazando', 'delete-replaced' => 'Retirando'][$m['op']] ?? null;
            $label = friendly((string) $m['type'], (string) $m['urn']);
            if ($verb !== null && $label !== null) {
                $logs[] = ['kind' => 'pending', 'op' => $m['op'], 'text' => "{$verb} {$label}…", 'key' => $m['urn']];
            }
        } elseif (isset($e['resOutputsEvent']['metadata'])) {
            $m = $e['resOutputsEvent']['metadata'];
            $label = friendly((string) $m['type'], (string) $m['urn']);
            if ($label !== null && in_array($m['op'], ['create', 'delete', 'update', 'replace'], true)) {
                $done = $m['op'] === 'delete' ? 'eliminado' : 'listo';
                $logs[] = ['kind' => 'done', 'op' => $m['op'], 'text' => "$label $done", 'key' => $m['urn']];
            }
        } elseif (isset($e['diagnosticEvent']) && ($e['diagnosticEvent']['severity'] ?? '') === 'error') {
            $logs[] = ['kind' => 'error', 'text' => trim(mb_substr((string) $e['diagnosticEvent']['message'], 0, 220))];
        } elseif (isset($e['summaryEvent'])) {
            $logs[] = ['kind' => 'summary', 'text' => 'Pulumi terminó de aplicar los cambios'];
        }
    }
    return [$logs, (string) ($json['continuationToken'] ?? $after)];
}

function friendly(string $type, string $urn): ?string
{
    $map = [
        'aws:ec2/vpc:Vpc' => 'VPC (red privada)',
        'aws:ec2/subnet:Subnet' => 'subred',
        'aws:ec2/internetGateway:InternetGateway' => 'Internet Gateway',
        'aws:ec2/eip:Eip' => 'IP elástica del NAT',
        'aws:ec2/natGateway:NatGateway' => 'NAT Gateway (≈2 min)',
        'aws:ec2/routeTable:RouteTable' => 'tabla de rutas',
        'aws:ec2/routeTableAssociation:RouteTableAssociation' => 'asociación de rutas',
        'aws:ec2/vpcEndpoint:VpcEndpoint' => 'endpoint S3 privado',
        'aws:ec2/defaultSecurityGroup:DefaultSecurityGroup' => 'security group por defecto (bloqueado)',
        'aws:ec2/flowLog:FlowLog' => 'VPC Flow Logs',
        'aws:ec2/securityGroup:SecurityGroup' => 'security group',
        'aws:vpc/securityGroupIngressRule:SecurityGroupIngressRule' => 'regla de entrada',
        'aws:vpc/securityGroupEgressRule:SecurityGroupEgressRule' => 'regla de salida',
        'aws:iam/role:Role' => 'rol IAM',
        'aws:iam/rolePolicy:RolePolicy' => 'política IAM',
        'aws:cloudwatch/logGroup:LogGroup' => 'log group de CloudWatch',
        'aws:lb/loadBalancer:LoadBalancer' => 'Application Load Balancer (≈3 min)',
        'aws:lb/targetGroup:TargetGroup' => 'target group',
        'aws:lb/listener:Listener' => 'listener HTTP :80',
        'aws:ecs/cluster:Cluster' => 'cluster ECS',
        'aws:ecs/clusterCapacityProviders:ClusterCapacityProviders' => 'capacidad Fargate Spot',
        'aws:ecs/taskDefinition:TaskDefinition' => 'task definition',
        'aws:ecs/service:Service' => 'servicio ECS (esperando tareas sanas)',
    ];
    if (!isset($map[$type])) {
        return null; // componentes lógicos y recursos sin interés para la demo
    }
    $name = substr($urn, (int) strrpos($urn, '::') + 2);
    $name = preg_replace('/^hello-api-staging-(network|security|compute)-/', '', $name);
    return $map[$type] . ($name !== '' ? " · $name" : '');
}

/* ============================================================================ Utilidades */

function checkHealth(string $url): bool
{
    [$code, $json] = http('GET', rtrim($url, '/') . '/health', ['User-Agent: democontrol'], null, 4);
    return $code === 200 && ($json['status'] ?? '') === 'ok';
}

function http(string $method, string $url, array $headers, ?array $body = null, int $timeout = 12): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_HTTPHEADER => array_merge($headers, $body !== null ? ['Content-Type: application/json'] : []),
        CURLOPT_POSTFIELDS => $body !== null ? json_encode($body) : null,
    ]);
    $raw = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$code, is_string($raw) ? (json_decode($raw, true) ?? []) : []];
}

function respond(int $code, array $payload): never
{
    http_response_code($code);
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
