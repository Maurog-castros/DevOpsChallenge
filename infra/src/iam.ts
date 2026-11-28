import * as pulumi from '@pulumi/pulumi';

import { resourceName, type NamingConfig } from './config.js';

/**
 * Utilidades IAM compartidas por el stack de la aplicación y el stack bootstrap.
 *
 * Las políticas se construyen como objetos tipados (no strings sueltos) para que los
 * tests puedan inspeccionarlas y para que un error de estructura falle al compilar.
 */

interface BaseStatement {
  Sid?: string;
  Effect: 'Allow' | 'Deny';
  Principal?: Record<string, string | string[]> | '*';
  Resource?: string | string[];
  Condition?: Record<string, Record<string, string | string[]>>;
}

/** Una sentencia usa `Action` (lo listado) o `NotAction` (todo menos lo listado). */
export type PolicyStatement =
  | (BaseStatement & { Action: string | string[]; NotAction?: never })
  | (BaseStatement & { NotAction: string | string[]; Action?: never });

export interface PolicyDocument {
  Version: '2012-10-17';
  Statement: PolicyStatement[];
}

export function policyDocument(...statements: PolicyStatement[]): PolicyDocument {
  return { Version: '2012-10-17', Statement: statements };
}

/**
 * Política de confianza para un servicio de AWS, con protección "confused deputy":
 * solo se acepta la solicitud si proviene de esta cuenta (y, opcionalmente, de un ARN
 * concreto). Así otro cliente de AWS no puede hacer que el servicio asuma este rol.
 */
export function serviceTrustPolicy(
  service: string,
  accountId: string,
  sourceArnLike?: string,
): PolicyDocument {
  const condition: PolicyStatement['Condition'] = {
    StringEquals: { 'aws:SourceAccount': accountId },
  };
  if (sourceArnLike) condition.ArnLike = { 'aws:SourceArn': sourceArnLike };
  return policyDocument({
    Effect: 'Allow',
    Principal: { Service: service },
    Action: 'sts:AssumeRole',
    Condition: condition,
  });
}

/**
 * [EXTRA] Nombre del permissions boundary del entorno. Lo crea el stack bootstrap y
 * TODOS los roles del stack de la aplicación deben llevarlo: el rol de despliegue solo
 * puede crear roles que lo incluyan, de modo que ningún rol creado por el pipeline
 * puede tener más permisos que los que el boundary permite (evita escalada).
 */
export function permissionsBoundaryName(cfg: NamingConfig): string {
  return resourceName(cfg, 'permissions-boundary');
}

export function permissionsBoundaryArn(
  cfg: NamingConfig,
  accountId: pulumi.Input<string>,
): pulumi.Output<string> {
  return pulumi.interpolate`arn:aws:iam::${accountId}:policy/${permissionsBoundaryName(cfg)}`;
}
