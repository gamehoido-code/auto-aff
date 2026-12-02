import React from 'react';
import { Composition } from 'remotion';
import { AffiliateVideo, AffiliateVideoProps } from './AffiliateVideo';

const FPS = 30;

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="AffiliateShort9x16"
      component={AffiliateVideo}
      durationInFrames={1800}
      fps={FPS}
      width={1080}
      height={1920}
      defaultProps={{
        clean_name: 'Sản phẩm mẫu',
        price_min: 199000,
        price_max: 299000,
        total_duration_sec: 10,
        target_platform: 'tiktok',
        bgm_file: null,
        sfx: { whoosh: null, pop: null, ding: null },
        shots: [],
      }}
      calculateMetadata={({ props }: { props: AffiliateVideoProps }) => {
        const totalSec = Math.max(props.total_duration_sec || 5, 3);
        return {
          durationInFrames: Math.ceil(totalSec * FPS),
          fps: FPS,
          width: 1080,
          height: 1920,
        };
      }}
    />
  );
};
