/**
 * Anonymous driver connections for tools (same path as the web app): Cognito guest credentials ->
 * SigV4-presigned WSS URL -> MQTT 5 with clientId = Cognito identity id.
 */
import { CognitoIdentityClient, GetCredentialsForIdentityCommand, GetIdCommand } from '@aws-sdk/client-cognito-identity';
import { connect, type IClientOptions, type MqttClient } from 'mqtt';
import { REGION } from '../web-config/aws.js';
import { presignIotWssUrl, type AwsCreds } from '../smoke/presign.js';

export interface Guest {
  identityId: string;
  creds: AwsCreds;
}

export async function newGuest(cognito: CognitoIdentityClient, poolId: string): Promise<Guest> {
  const { IdentityId } = await cognito.send(new GetIdCommand({ IdentityPoolId: poolId }));
  if (!IdentityId) throw new Error('GetId returned no IdentityId');
  const { Credentials: c } = await cognito.send(new GetCredentialsForIdentityCommand({ IdentityId }));
  if (!c?.AccessKeyId || !c.SecretKey || !c.SessionToken) throw new Error('GetCredentialsForIdentity returned no credentials');
  return { identityId: IdentityId, creds: { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretKey, sessionToken: c.SessionToken } };
}

/** Resolves on CONNACK; rejects on error, close or timeout. */
export async function openMqtt(endpoint: string, guest: Guest, timeoutMs = 10_000): Promise<MqttClient> {
  const url = await presignIotWssUrl({ endpoint, region: REGION, credentials: guest.creds });
  const opts: IClientOptions = { protocolVersion: 5, clientId: guest.identityId, clean: true, keepalive: 30, reconnectPeriod: 0, connectTimeout: timeoutMs };
  return new Promise((resolve, reject) => {
    const client = connect(url, opts);
    const timer = setTimeout(() => fail(new Error(`no CONNACK within ${timeoutMs} ms`)), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      client.off('connect', onConnect);
      client.off('error', fail);
      client.off('close', onClose);
    };
    function fail(err: Error) {
      cleanup();
      client.end(true);
      reject(err);
    }
    function onConnect() {
      cleanup();
      client.on('error', () => undefined);
      resolve(client);
    }
    function onClose() {
      fail(new Error('connection closed before CONNACK'));
    }
    client.once('connect', onConnect);
    client.once('error', fail);
    client.once('close', onClose);
  });
}

/** Subscribe one filter at a time at QoS 1 (IoT: max 8 filters per SUBSCRIBE packet). */
export async function subscribeAll(client: MqttClient, filters: readonly string[]): Promise<void> {
  for (const f of filters) {
    const granted = await client.subscribeAsync(f, { qos: 1 });
    if (granted.some((g) => g.qos >= 128)) throw new Error(`SUBACK refused ${f}`);
  }
}
