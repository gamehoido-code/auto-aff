import React from 'react';
import {
  AbsoluteFill,
  Audio,
  Series,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { ShotVisual } from './components/ShotVisual';
import { ReviewPipCard } from './components/ReviewPipCard';
import { SafeCaptions, TargetPlatform } from './components/SafeCaptions';

export interface RemotionShotItem {
  shot_id: number;
  beat: string;
  voiceover_text: string;
  on_screen_text: string;
  exact_duration_sec: number;
  audio_rel_path: string;
  has_clip: boolean;
  clip_rel_path: string | null;
  image_rel_path: string | null;
  review_image_rel_path: string | null;
}

export interface AffiliateVideoProps {
  clean_name: string;
  price_min: number;
  price_max?: number;
  total_duration_sec: number;
  target_platform: TargetPlatform;
  bgm_file: string | null;
  sfx?: { whoosh: string | null; pop: string | null; ding: string | null };
  shots: RemotionShotItem[];
}

export const AffiliateVideo: React.FC<AffiliateVideoProps> = ({
  price_min,
  price_max = 0,
  target_platform = 'tiktok',
  bgm_file,
  sfx,
  shots,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const progressWidthPct = interpolate(frame, [0, durationInFrames], [0, 100], {
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: '#09090b',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      {bgm_file && <Audio src={staticFile(bgm_file)} volume={0.12} loop />}

      <Series>
        {shots.map((shot, index) => {
          const shotFrames = Math.max(15, Math.ceil(shot.exact_duration_sec * fps));
          return (
            <Series.Sequence key={shot.shot_id} durationInFrames={shotFrames}>
              <AbsoluteFill>
                <ShotVisual
                  hasClip={shot.has_clip}
                  clipRelPath={shot.clip_rel_path}
                  imageRelPath={shot.image_rel_path}
                  shotIndex={index}
                  durationInFrames={shotFrames}
                />

                {shot.review_image_rel_path && (
                  <ReviewPipCard reviewImageRelPath={shot.review_image_rel_path} />
                )}

                <SafeCaptions
                  beat={shot.beat}
                  onScreenText={shot.on_screen_text}
                  voiceoverText={shot.voiceover_text}
                  durationInFrames={shotFrames}
                  priceMin={price_min}
                  priceMax={price_max}
                  targetPlatform={target_platform}
                />

                {shot.audio_rel_path && (
                  <Audio src={staticFile(shot.audio_rel_path)} volume={1.0} />
                )}

                {index === 0 && sfx?.whoosh && <Audio src={staticFile(sfx.whoosh)} volume={0.45} />}
                {shot.review_image_rel_path && sfx?.pop && <Audio src={staticFile(sfx.pop)} volume={0.5} />}
                {(shot.beat === 'SOLUTION_INTRO_10_18S' || shot.beat === 'CTA_54_60S') && sfx?.ding && (
                  <Audio src={staticFile(sfx.ding)} volume={0.4} />
                )}
              </AbsoluteFill>
            </Series.Sequence>
          );
        })}
      </Series>

      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 10,
          backgroundColor: 'rgba(255, 255, 255, 0.18)',
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${progressWidthPct}%`,
            backgroundColor: '#FF6722',
          }}
        />
      </div>
    </AbsoluteFill>
  );
};
