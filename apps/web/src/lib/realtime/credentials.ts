/**
 * Anonymous guest credentials from the Cognito Identity Pool (unauthenticated identities).
 * The provider caches the identity id (IndexedDB) and refreshes the temporary credentials before
 * they expire. Drivers never sign in and never give a name or phone number.
 */
import { fromCognitoIdentityPool } from '@aws-sdk/credential-provider-cognito-identity';

export interface GuestCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  expiration?: Date | undefined;
  /** Cognito identity id, also used as the MQTT client id (the IoT policy can lock it). */
  identityId: string;
}

export type GuestCredentialProvider = () => Promise<GuestCredentials>;

export function createGuestCredentialProvider(
  region: string,
  identityPoolId: string,
): GuestCredentialProvider {
  const provider = fromCognitoIdentityPool({ identityPoolId, clientConfig: { region } });
  return async () => {
    const c = await provider();
    return {
      accessKeyId: c.accessKeyId,
      secretAccessKey: c.secretAccessKey,
      sessionToken: c.sessionToken,
      expiration: c.expiration,
      identityId: c.identityId,
    };
  };
}
