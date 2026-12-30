/** Contours interpolate between the two edges of each fold. */
function contours(start: number[], end: number[], count: number) {
  return Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    const p = start.map((v, k) => (v + (end[k] - v) * t).toFixed(1));
    return <path key={i} d={`M${p.slice(0, 2)} C${p.slice(2)}`} opacity={0.62 - t * 0.46} />;
  });
}

const ridges = contours(
  [-30, 156, 300, 250, 184, 675, 756, 591, 1190, 527, 1208, 103, 1540, 230],
  [-30, 600, 290, 520, 370, 360, 696, 577, 1150, 891, 1255, 324, 1540, 42],
  74,
);
const ripples = contours(
  [-30, 332, 215, 200, 298, 638, 774, 644, 1205, 649, 1214, 325, 1540, 294],
  [-30, 220, 259, 499, 296, 661, 745, 551, 1185, 443, 1310, 163, 1540, 469],
  36,
);

export default function FlowArt() {
  return (
    <svg className="flow-art" viewBox="0 0 1500 880" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="spectrum">
          <stop stopColor="#c17bff" />
          <stop offset=".18" stopColor="#855cff" />
          <stop offset=".45" stopColor="#5744f3" />
          <stop offset=".66" stopColor="#4463ff" />
          <stop offset=".84" stopColor="#2589ff" />
          <stop offset="1" stopColor="#4cf1f2" />
        </linearGradient>
        <linearGradient id="edge">
          <stop stopColor="#f7d5ff" />
          <stop offset=".16" stopColor="#bd95ff" />
          <stop offset=".38" stopColor="#8588ff" />
          <stop offset=".73" stopColor="#7873ff" />
          <stop offset=".92" stopColor="#69dfff" />
          <stop offset="1" stopColor="#adfff9" />
        </linearGradient>
        <path id="crest" d="M-30 156C300 250 184 675 756 591 1190 527 1208 103 1540 230" />
        <path id="tide" d="M-30 332C215 200 298 638 774 644 1205 649 1214 325 1540 294" />
        <filter id="haze" x="-25%" y="-100%" width="150%" height="300%">
          <feGaussianBlur stdDeviation="32" />
        </filter>
        <filter id="glow" x="-10%" y="-50%" width="120%" height="200%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
      <g fill="none" stroke="url(#spectrum)">
        <g filter="url(#haze)" strokeWidth="86" opacity=".46">
          <use href="#crest" />
          <use href="#tide" />
        </g>
        <g filter="url(#glow)" opacity=".8">
          <use href="#crest" strokeWidth="17" />
          <use href="#tide" strokeWidth="10" />
        </g>
        <g strokeWidth="1.2">{ridges}</g>
        <g stroke="url(#edge)" strokeWidth=".75">
          {ripples}
        </g>
        <g stroke="url(#edge)">
          <use href="#crest" strokeWidth="1.7" />
          <use href="#tide" strokeWidth="1.3" />
        </g>
      </g>
    </svg>
  );
}
