import React, { useMemo } from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';

export type TargetPlatform = 'tiktok' | 'facebook_reels' | 'youtube_shorts';

interface SafeCaptionsProps {
  beat: string;
  onScreenText: string;
  voiceoverText: string;
  durationInFrames: number;
  priceMin: number;
  priceMax?: number;
  targetPlatform: TargetPlatform;
}

function splitIntoChunks(text: string, wordsPerChunk = 5): string[][] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[][] = [];
  for (let i = 0; i < words.length; i += wordsPerChunk) {
    chunks.push(words.slice(i, i + wordsPerChunk));
  }
  return chunks.length > 0 ? chunks : [[text]];
}

export const SafeCaptions: React.FC<SafeCaptionsProps> = ({
  beat,
  onScreenText,
  voiceoverText,
  durationInFrames,
  priceMin,
  priceMax = 0,
  targetPlatform,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const isHook = beat === 'HOOK_0_3S';
  const isFlaw = beat === 'HONEST_FLAW_35_48S';
  const isCta = beat === 'CTA_54_60S';

  const chunks = useMemo(() => splitIntoChunks(voiceoverText, 5), [voiceoverText]);
  const framesPerChunk = Math.max(1, durationInFrames / chunks.length);
  const currentChunkIndex = Math.min(chunks.length - 1, Math.floor(frame / framesPerChunk));
  const activeWords = chunks[currentChunkIndex];

  const frameInsideChunk = frame - currentChunkIndex * framesPerChunk;
  const framesPerWord = Math.max(1, framesPerChunk / activeWords.length);
  const activeWordIndex = Math.min(activeWords.length - 1, Math.floor(frameInsideChunk / framesPerWord));

  const badgePop = spring({
    frame,
    fps,
    config: { damping: 15, stiffness: 200 },
  });

  const pulseOffset = Math.sin((frame / fps) * Math.PI * 3.5) * 14;

  const ctaConfig = {
    tiktok: {
      label: '↙ BẤM GIỎ HÀNG MÀU VÀNG GÓC TRÁI',
      style: { left: 54, bottom: 230 + pulseOffset },
    },
    facebook_reels: {
      label: 'BẤM ICON BÌNH LUẬN (LINK GHIM) ➔',
      style: { right: 135 + pulseOffset, bottom: 540 },
    },
    youtube_shorts: {
      label: '↙ XEM SẢN PHẨM & LINK Ở MÔ TẢ',
      style: { left: 54, bottom: 260 + pulseOffset },
    },
  }[targetPlatform];

  return (
    <>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: 780,
          background: 'linear-gradient(to top, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.45) 55%, rgba(0,0,0,0) 100%)',
          pointerEvents: 'none',
        }}
      />

      <div
        style={{
          position: 'absolute',
          top: 170,
          left: 48,
          maxWidth: isHook ? 960 : 660,
          transform: `scale(${interpolate(badgePop, [0, 1], [0.85, 1])})`,
          opacity: badgePop,
        }}
      >
        <div
          style={{
            display: 'inline-block',
            backgroundColor: isFlaw ? '#EF4444' : '#FF6722',
            color: '#FFFFFF',
            fontSize: isHook ? 46 : 30,
            fontWeight: 900,
            padding: isHook ? '16px 28px' : '10px 20px',
            borderRadius: 16,
            lineHeight: 1.25,
            boxShadow: '0 10px 30px rgba(255, 103, 34, 0.45)',
            textTransform: 'uppercase',
          }}
        >
          {onScreenText}
        </div>

        {(beat === 'SOLUTION_INTRO_10_18S' || beat === 'VALUE_RECAP_48_54S') && priceMin > 0 && (
          <div
            style={{
              marginTop: 14,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 14,
              backgroundColor: 'rgba(15, 17, 21, 0.92)',
              border: '2px solid #FF5C02',
              padding: '10px 20px',
              borderRadius: 14,
            }}
          >
            {priceMax > priceMin && (
              <span style={{ color: '#A1A1AA', fontSize: 24, textDecoration: 'line-through', fontWeight: 600 }}>
                {priceMax.toLocaleString('vi-VN')}đ
              </span>
            )}
            <span style={{ color: '#FF6722', fontSize: 32, fontWeight: 900 }}>
              {priceMin.toLocaleString('vi-VN')}đ
            </span>
          </div>
        )}
      </div>

      <div
        style={{
          position: 'absolute',
          left: 54,
          right: 150,
          bottom: 490,
          display: 'flex',
          justifyContent: 'flex-start',
        }}
      >
        <div
          style={{
            backgroundColor: 'rgba(9, 9, 11, 0.85)',
            borderLeft: '6px solid #FF6722',
            padding: '16px 24px',
            borderRadius: '6px 18px 18px 6px',
            fontSize: 42,
            fontWeight: 800,
            lineHeight: 1.35,
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0 11px',
          }}
        >
          {activeWords.map((word, wIdx) => {
            const isCurrent = wIdx === activeWordIndex;
            return (
              <span
                key={wIdx}
                style={{
                  color: isCurrent ? '#FF6722' : '#FFFFFF',
                  transform: isCurrent ? 'scale(1.06)' : 'scale(1)',
                  textShadow: '0 2px 10px rgba(0,0,0,0.85)',
                }}
              >
                {word}
              </span>
            );
          })}
        </div>
      </div>

      {isCta && (
        <div
          style={{
            position: 'absolute',
            ...ctaConfig.style,
            backgroundColor: '#FF5C02',
            color: '#FFFFFF',
            fontSize: 30,
            fontWeight: 900,
            padding: '14px 24px',
            borderRadius: 18,
            boxShadow: '0 12px 32px rgba(255, 92, 2, 0.65)',
            zIndex: 20,
          }}
        >
          {ctaConfig.label}
        </div>
      )}
    </>
  );
};
