import React from 'react';
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

interface ShotVisualProps {
  hasClip: boolean;
  clipRelPath: string | null;
  imageRelPath: string | null;
  shotIndex: number;
  durationInFrames: number;
}

export const ShotVisual: React.FC<ShotVisualProps> = ({
  hasClip,
  clipRelPath,
  imageRelPath,
  shotIndex,
  durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const cutPunch = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 180 },
  });
  const introScale = interpolate(cutPunch, [0, 1], [1.04, 1]);

  if (hasClip && clipRelPath) {
    return (
      <AbsoluteFill style={{ backgroundColor: '#09090b', overflow: 'hidden' }}>
        <OffthreadVideo
          src={staticFile(clipRelPath)}
          muted
          loop
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            transform: `scale(${introScale})`,
          }}
        />
      </AbsoluteFill>
    );
  }

  const isZoomIn = shotIndex % 2 === 0;
  const kbScale = interpolate(
    frame,
    [0, durationInFrames],
    isZoomIn ? [1.03, 1.15] : [1.15, 1.03],
    { extrapolateRight: 'clamp' }
  );
  const kbTranslateX = interpolate(
    frame,
    [0, durationInFrames],
    isZoomIn ? [-14, 14] : [14, -14],
    { extrapolateRight: 'clamp' }
  );

  return (
    <AbsoluteFill style={{ backgroundColor: '#0f1115', overflow: 'hidden' }}>
      {imageRelPath ? (
        <>
          <Img
            src={staticFile(imageRelPath)}
            style={{
              position: 'absolute',
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              filter: 'blur(36px) brightness(0.45)',
              transform: 'scale(1.2)',
            }}
          />
          <Img
            src={staticFile(imageRelPath)}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              transform: `scale(${kbScale}) translateX(${kbTranslateX}px)`,
            }}
          />
        </>
      ) : (
        <AbsoluteFill
          style={{
            background: 'radial-gradient(circle at center, #27272a 0%, #09090b 100%)',
          }}
        />
      )}
    </AbsoluteFill>
  );
};
