/**
 * KkMaps: Amazon Location API key for the browser (Maps v2 styles and tiles: Standard light map and
 * Hybrid satellite imagery). Cognito guests can't call the new geo-maps APIs, so the web app uses
 * a referrer-restricted key (research/07 D7). The key value is never in code or outputs: the web
 * config builder fetches it with location:DescribeKey.
 */
import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnAPIKey } from 'aws-cdk-lib/aws-location';
import type { Construct } from 'constructs';

export interface MapsStackProps extends StackProps {
  /** Allowed HTTP referrers, e.g. https://*.amplifyapp.com/* and http://localhost:*\/* */
  referers: string[];
}

/**
 * The only map actions an API key accepts are geo-maps:GetTile, geo-maps:GetStaticMap or
 * geo-maps:* (Location API reference, ApiKeyRestrictions). Tiles of every style (vector and
 * satellite raster) are GetTile on the same provider resource.
 */
export const MAP_KEY_ACTIONS = ['geo-maps:GetTile', 'geo-maps:GetStaticMap'] as const;

/**
 * Drive navigation ("Where to?"): destination search and car routes, called from the browser with
 * the same referrer-restricted key (Places v2 and Routes v2 accept API keys; resources are the
 * provider/default ARNs of each service).
 */
export const NAV_KEY_ACTIONS = [
  'geo-places:Autocomplete',
  'geo-places:Suggest',
  'geo-places:GetPlace',
  'geo-places:Geocode',
  'geo-routes:CalculateRoutes',
] as const;

export class MapsStack extends Stack {
  readonly keyName: string;

  constructor(scope: Construct, id: string, props: MapsStackProps) {
    super(scope, id, props);

    const key = new CfnAPIKey(this, 'MapsApiKey', {
      keyName: 'kohra-kavach-maps',
      description:
        'Kohra Kavach web app: map tiles, place search and car routes (referrer-restricted)',
      noExpiry: true,
      // Allow restriction updates and stack deletion even when the key was used recently.
      forceUpdate: true,
      forceDelete: true,
      restrictions: {
        allowActions: [...MAP_KEY_ACTIONS, ...NAV_KEY_ACTIONS],
        allowResources: ['geo-maps', 'geo-places', 'geo-routes'].map(
          (svc) => `arn:${this.partition}:${svc}:${this.region}::provider/default`,
        ),
        allowReferers: props.referers,
      },
    });

    this.keyName = key.keyName;
    new CfnOutput(this, 'MapsApiKeyName', { value: key.keyName });
    new CfnOutput(this, 'MapsApiKeyArn', { value: key.attrArn });
  }
}
