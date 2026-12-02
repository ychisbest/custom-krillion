import defaultAds from '../config/ads.json';

export interface AdsConfig {
  enabled: boolean;
  native: {
    src: string;
    containerId: string;
  };
  socialBar: {
    src: string;
  };
  smartlink: {
    url: string;
    cooldownHours: number;
    triggerOnClick: number;
  };
}

const localModules = import.meta.glob<Partial<AdsConfig>>('../config/ads.local.json', {
  eager: true,
  import: 'default',
});
const localAds = Object.values(localModules)[0];

export const adsConfig: AdsConfig = {
  enabled: localAds?.enabled ?? defaultAds.enabled,
  native: {
    ...defaultAds.native,
    ...(localAds?.native ?? {}),
  },
  socialBar: {
    ...defaultAds.socialBar,
    ...(localAds?.socialBar ?? {}),
  },
  smartlink: {
    ...defaultAds.smartlink,
    ...(localAds?.smartlink ?? {}),
  },
};
