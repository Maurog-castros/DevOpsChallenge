<?php
/**
 * Plantilla de configuración de la API de la demo.
 *
 * NO se publica dentro del sitio: se copia como config.php a una carpeta FUERA de la
 * carpeta pública del hosting, por ejemplo /home/<usuario>/democontrol/config.php,
 * con permisos 0600. La API la busca en dirname(__DIR__, 2) . '/democontrol'.
 */
return [
    'github_repo' => 'Maurog-castros/DevOpsChallenge',
    'workflow' => 'demo-control.yml',
    // Token fine-grained de GitHub: solo este repositorio, permiso "Actions: Read and write".
    'github_token' => 'PEGA_AQUI_TOKEN_GITHUB',

    'pulumi_stack' => 'maurog-castros-gmail-com-org/hello-api/staging',
    // Token de Pulumi Cloud con acceso al stack.
    'pulumi_token' => 'PEGA_AQUI_TOKEN_PULUMI',

    // PIN: solo se guarda su hash SHA-256 calculado como sha256(pin_salt . PIN).
    // Genera una sal propia (32 caracteres hexadecimales) y no la cambies después.
    'pin_salt' => 'PEGA_AQUI_SAL_ALEATORIA',
    'pin_sha256' => 'PEGA_AQUI_HASH_DEL_PIN',
];
