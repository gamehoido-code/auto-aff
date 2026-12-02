import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

interface ReviewPipCardProps {
  reviewImageRelPath: string;
}

export const ReviewPipCard: React.FC<ReviewPipCardProps> = ({ reviewImageRelPath }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const entrance = spring({
    frame: Math.max(0, frame - 6),
    fps,
    config: { damping: 14, stiffness: 140 },
  });

  const translateY = interpolate(entrance, [0, 1], [-40, 0]);
  const opacity = interpolate(entrance, [0, 1], [0, 1]);

  return (
    <div
      style={{
        position: 'absolute',
        top: 170,
        right: 48,
        width: 280,
        backgroundColor: 'rgba(15, 17, 21, 0.92)',
        border: '2px solid #FF6722',
        borderRadius: 20,
        padding: 10,
        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.65)',
        transform: `translateY(${translateY}px)`,
        opacity,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 8,
          padding: '0 4px',
        }}
      >
        <span
          style={{
            backgroundColor: '#FF6722',
            color: '#FFFFFF',
            fontSize: 18,
            fontWeight: 800,
            padding: '3px 10px',
            borderRadius: 8,
            letterSpacing: 0.5,
          }}
        >
          ✓ ẢNH KHÁCH MUA
        </span>
        <span style={{ color: '#FACC15', fontSize: 18, fontWeight: 700 }}>★★★★★</span>
      </div>
      <Img
        src={staticFile(reviewImageRelPath)}
        style={{
          width: '100%',
          height: 310,
          objectFit: 'cover',
          borderRadius: 12,
          display: 'block',
        }}
      />
    </div>
  );
};
