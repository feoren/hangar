// The second brain's shaders (ADR 0040, "Drawing"): the lit body, the neurons as shaded solids on
// point sprites, the synapses as ribbons with a real width, the soft halos and the dust. Colors go
// out with premultiplied alpha; what glows covers a little less than it shines, so light adds up
// gently and never burns out to white. brainRender.ts compiles them and feeds their uniforms.

import { MATERIALS } from "./brainMesh";

/** Places the dust keeps away from at most (the shader's array). */
export const MAX_AVOID = 8;
/** Segments of one drawn synapse; enough for a smooth arc at the brain's size. */
export const CURVE_SEGMENTS = 14;
/** Kinds of nodes, by `aKind`: what each neuron and sprite looks like. */
export const NODE = { file: 0, note: 1, dir: 2, root: 3, core: 4, spark: 5 } as const;
/** How the body's surface is drawn, by `uPattern` (brainRender.ts `BrainSurface`). */
export const PATTERNS = { plain: 0, hatch: 1, scan: 2, contour: 3, thermal: 4 } as const;

/** Depth to fog: 0 in front, 1 at the far end of the shape. */
const FOG = `
uniform float uNear;
uniform float uFar;
float fogAt(float depth) {
  return clamp((depth - uNear) / (uFar - uNear), 0.0, 1.0);
}`;

/**
 * A turning disc (brainOrbits.ts discAngle): axis, rates (inner, outer, sway, sway rate), band
 * (core in, core out, reach) and the motion time; uSpinOn 0 holds everything still.
 */
const SPIN = `
uniform float uSpinOn;
uniform vec3 uSpinAxis;
uniform vec4 uSpinRates;
uniform vec3 uSpinBand;
uniform float uSpinTime;
float spinAt(vec3 p) {
  if (uSpinOn < 0.5) return 0.0;
  float r = length(p - dot(p, uSpinAxis) * uSpinAxis);
  float core = 1.0 - smoothstep(uSpinBand.x, uSpinBand.y, r);
  return mix(uSpinRates.y, uSpinRates.x, core) * uSpinTime
    + uSpinRates.z * (1.0 - min(1.0, r / max(uSpinBand.z, 0.000001))) * sin(uSpinRates.w * uSpinTime);
}
vec3 spun(vec3 p, float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return p * c + cross(uSpinAxis, p) * s + uSpinAxis * dot(uSpinAxis, p) * (1.0 - c);
}`;

export const BODY_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in float aCrease;
layout(location = 3) in float aMaterial;
layout(location = 4) in float aAlpha;
// A flock: where this copy swims and how (yaw, pitch, size, phase).
layout(location = 5) in vec3 aPlace;
layout(location = 6) in vec4 aPose;
uniform mat4 uMvp;
uniform mat4 uView;
uniform mat4 uModel;
uniform float uFlock;
uniform float uTime;
uniform vec3 uMaterials[${String(MATERIALS.length)}];
${FOG}
// The depth pass and the color pass must agree on every pixel.
invariant gl_Position;
out vec3 vNormal;
out vec3 vEye;
out vec3 vColor;
out float vUp;
out float vHeight;
out float vCrease;
out float vAlpha;
out float vFog;
flat out float vShines;
void main() {
  vec3 world;
  vec3 normal;
  if (uFlock > 0.5) {
    float cp = cos(aPose.y);
    float sp = sin(aPose.y);
    float cy = cos(aPose.x);
    float sy = sin(aPose.x);
    mat3 turn = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy)
      * mat3(cp, sp, 0.0, -sp, cp, 0.0, 0.0, 0.0, 1.0);
    vec3 p = aPos * aPose.z;
    // The stroke of the tail: stronger toward the back, the head still.
    float back = clamp(0.35 - aPos.x, 0.0, 1.0);
    p.z += aPose.z * 0.16 * back * back * sin(uTime * 5.0 + aPose.w - back * 3.0);
    world = turn * p + aPlace;
    normal = turn * aNormal;
  } else {
    world = (uModel * vec4(aPos, 1.0)).xyz;
    normal = mat3(uModel) * aNormal;
  }
  vec4 clip = uMvp * vec4(world, 1.0);
  gl_Position = clip;
  int material = int(aMaterial + 0.5);
  vColor = uMaterials[material];
  vShines = material == ${String(MATERIALS.indexOf("light"))}
    || material == ${String(MATERIALS.indexOf("sun"))} ? 1.0 : 0.0;
  vNormal = mat3(uView) * normal;
  vEye = -(uView * vec4(world, 1.0)).xyz;
  vUp = normal.y;
  vHeight = world.y;
  vCrease = aCrease;
  vAlpha = aAlpha;
  vFog = fogAt(clip.w);
}`;

export const BODY_FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vEye;
in vec3 vColor;
in float vUp;
in float vHeight;
in float vCrease;
in float vAlpha;
in float vFog;
flat in float vShines;
uniform float uInk;
uniform vec3 uBase;
uniform vec4 uRim;
uniform vec4 uSeam;
uniform float uGloss;
uniform float uOpacity;
uniform float uSolid;
uniform float uPixel;
uniform int uPattern;
uniform vec3 uCold;
uniform vec3 uHot;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 eye = normalize(vEye);
  float facing = abs(dot(n, eye));
  vec3 key = normalize(vec3(-0.45, 0.8, 0.6));
  vec3 fill = normalize(vec3(0.8, 0.1, 0.35));
  float lit = max(0.0, (dot(n, key) + 0.3) / 1.3);
  float soft = max(0.0, dot(n, fill));
  float light = mix(0.2 + 0.9 * lit + 0.16 * soft + 0.08 * vUp,
                    0.52 + 0.5 * lit + 0.1 * soft + 0.06 * vUp, uInk);
  float shade = 1.0 - vCrease * mix(0.62, 0.42, uInk);
  float edge = pow(1.0 - facing, 2.6);
  vec3 color = vColor * light * shade;
  if (uPattern == ${String(PATTERNS.hatch)}) {
    // Pen strokes: one set of lines in the half shade, a second across it in the deep shade. On
    // dark paper it is chalk: the strokes lie where the light falls, and the shade stays dark.
    float chalk = 1.0 - step(0.35, dot(uBase, vec3(0.3333)));
    float bright = light * shade;
    float tone = mix(bright * mix(0.95, 0.85, uInk), 1.42 - bright, chalk);
    vec2 at = gl_FragCoord.xy / uPixel;
    float one = abs(fract((at.x + at.y) / 5.0) - 0.5) * 2.0;
    float two = abs(fract((at.x - at.y) / 5.0) - 0.5) * 2.0;
    float ink = smoothstep(0.0, 0.35, (0.86 - tone) * 1.5 - one * 0.85)
              + smoothstep(0.0, 0.35, (0.6 - tone) * 1.7 - two * 0.85);
    vec3 ground = vColor * mix(1.0, 0.2 + 0.85 * bright * bright, chalk);
    color = mix(ground, uSeam.rgb, clamp(ink, 0.0, 1.0) * uSeam.a);
  } else if (uPattern == ${String(PATTERNS.scan)}) {
    float line = 0.5 + 0.5 * sin(gl_FragCoord.y / uPixel * 2.0944);
    color *= 0.72 + 0.5 * line;
  } else if (uPattern == ${String(PATTERNS.contour)}) {
    // Lines of equal height, as on a map, over a barely tinted form.
    float level = vHeight * 34.0;
    float width = max(fwidth(level), 0.0001);
    float line = 1.0 - smoothstep(0.6, 1.5, abs(fract(level - 0.5) - 0.5) / width);
    float flatness = smoothstep(0.35, 0.9, abs(vUp));
    color = mix(color, uSeam.rgb, line * (1.0 - flatness) * uSeam.a);
  } else if (uPattern == ${String(PATTERNS.thermal)}) {
    // A thermal camera: warm where the surface faces the eye, cold along the edge and in folds.
    float warmth = clamp(facing * 0.75 + lit * 0.35 - vCrease * 0.45, 0.0, 1.0);
    vec3 heat = mix(uCold, vColor, smoothstep(0.0, 0.55, warmth));
    color = mix(heat, uHot, smoothstep(0.55, 1.05, warmth) * 0.55);
  }
  if (uPattern != ${String(PATTERNS.hatch)} && uPattern != ${String(PATTERNS.contour)}) {
    color = mix(color, uSeam.rgb, smoothstep(0.35, 1.0, vCrease) * uSeam.a);
  }
  vec3 halfway = normalize(key + eye);
  color += uGloss * pow(max(dot(n, halfway), 0.0), 36.0) * mix(uRim.rgb, vec3(1.0), 0.5);
  // The rim: light round a dark body, a drawn outline round one on paper.
  color = mix(color + uRim.rgb * edge * uRim.a, mix(color, uRim.rgb, edge * uRim.a), uInk);
  color = mix(color, vColor * (1.0 + 0.15 * (1.0 - uInk) - 0.35 * vCrease), vShines);
  float far = vFog * vFog;
  color = mix(color, uBase, far * mix(0.55, 0.45, uInk));
  float alpha = mix(mix(vAlpha, 1.0, edge), 1.0, uSolid) * uOpacity;
  outColor = vec4(color * alpha, alpha);
}`;

/**
 * Gas: soft puffs of cloud, each a square with a piece of drawn noise. Those without a normal face
 * the eye; the others lie in their plane and turn with the disc as the dust does.
 */
export const GAS_VS = `#version 300 es
layout(location = 0) in vec4 aPuff;
layout(location = 1) in vec3 aLook;
layout(location = 2) in vec3 aNormal;
layout(location = 3) in float aStretch;
uniform mat4 uMvp;
uniform mat4 uView;
uniform vec3 uMaterials[${String(MATERIALS.length)}];
uniform float uMiddle;
uniform float uFront;
${SPIN}
${FOG}
out vec2 vAt;
out vec2 vPiece;
out vec3 vColor;
out float vDensity;
out float vFog;
void main() {
  vec2 corner = vec2(float(gl_VertexID % 2), float(gl_VertexID / 2)) * 2.0 - 1.0;
  vAt = corner;
  float seed = fract(sin(dot(aPuff.xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  vPiece = corner * (0.16 + 0.05 * seed) + vec2(seed, fract(seed * 17.31));
  float c = cos(aLook.z);
  float s = sin(aLook.z);
  vec2 spread = mat2(c, s, -s, c) * (corner * vec2(aStretch, 1.0)) * aPuff.w;
  vec3 right = vec3(uView[0][0], uView[1][0], uView[2][0]);
  vec3 up = vec3(uView[0][1], uView[1][1], uView[2][1]);
  float turned = 0.0;
  if (dot(aNormal, aNormal) > 0.25) {
    right = normalize(cross(aNormal, vec3(0.0, 0.0, 1.0)));
    up = cross(aNormal, right);
    turned = spinAt(aPuff.xyz);
  }
  vec3 world = spun(aPuff.xyz + right * spread.x + up * spread.y, turned);
  vec4 clip = uMvp * vec4(world, 1.0);
  gl_Position = clip;
  vColor = uMaterials[int(aLook.x + 0.5)];
  vFog = fogAt(clip.w);
  // What lies before the middle is drawn once more as a thin veil over the neurons.
  float before = 1.0 - smoothstep(-0.25, 0.1, (uMvp * vec4(aPuff.xyz, 1.0)).w - uMiddle);
  vDensity = aLook.y * (uFront > 0.5 ? before * 0.35 : 1.0);
}`;

export const GAS_FS = `#version 300 es
precision highp float;
in vec2 vAt;
in vec2 vPiece;
in vec3 vColor;
in float vDensity;
in float vFog;
uniform sampler2D uNoise;
uniform vec3 uBase;
uniform float uInk;
uniform float uStrength;
out vec4 outColor;
void main() {
  float r2 = dot(vAt, vAt);
  if (r2 > 1.0) discard;
  float coarse = texture(uNoise, vPiece).r;
  float fine = texture(uNoise, vPiece * 2.7 + coarse * 0.12).r;
  float cloud = coarse * 0.62 + fine * 0.38;
  float fall = exp(-r2 * 2.6) * (1.0 - r2);
  float a = fall * smoothstep(0.26, 0.74, cloud + fall * 0.22);
  // On paper the puffs lie over each other like washes, so each stays thin.
  a = min(1.0, a * abs(vDensity) * mix(1.0, 0.85, uInk)) * uStrength * (1.0 - vFog * 0.35);
  if (vDensity < 0.0) {
    vec3 shade = mix(uBase * 0.45, mix(uBase, vColor, 0.4), uInk);
    outColor = vec4(shade * a, a);
    return;
  }
  vec3 color = vColor * mix(0.7 + 0.75 * cloud, 1.12 - 0.3 * cloud, uInk);
  outColor = vec4(min(color, vec3(1.0)) * a, a * mix(0.62, 1.0, uInk));
}`;

/** Neurons and sprites; `uHalo` above 0 draws their halos instead, wider and soft. */
export const NODE_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in float aSize;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aGlow;
layout(location = 4) in float aDim;
layout(location = 5) in vec3 aTint;
layout(location = 6) in float aKind;
uniform mat4 uMvp;
uniform float uScale;
uniform float uPixel;
uniform float uHalo;
uniform float uTime;
uniform float uBreath;
${FOG}
out vec3 vColor;
out float vGlow;
out float vAlpha;
out float vFog;
out float vRadius;
flat out int vKind;
void main() {
  float seed = fract(sin(dot(aPos, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  vec4 clip = uMvp * vec4(aPos, 1.0);
  gl_Position = clip;
  vKind = int(aKind + 0.5);
  float glow = clamp(aGlow, 0.0, 1.0);
  float breathing = 1.0 + uBreath * 0.05 * sin(uTime * (0.45 + seed * 0.9) + seed * 6.2831);
  float size = aSize * (1.0 + glow * 0.35) * breathing * uScale / clip.w;
  // Never smaller than a clear dot; a margin of two pixels holds the smooth edge.
  float solid = max(3.5 * uPixel, size);
  gl_PointSize = uHalo > 0.0 ? solid * 3.4 : solid + 2.0 * uPixel;
  vRadius = solid * 0.5 / (gl_PointSize * 0.5);
  vGlow = glow;
  vFog = fogAt(clip.w);
  vColor = mix(aColor, aTint, glow);
  vAlpha = mix(1.0, 0.13, aDim);
  if (uHalo > 0.0) {
    float own = vKind == ${String(NODE.spark)} ? 1.0 : glow;
    vAlpha *= own * 0.85 + max(0.0, uHalo - 0.5) * 0.45;
    // Nothing to see: out of the view instead of a wide empty square.
    if (vAlpha < 0.02) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
}`;

export const NODE_FS = `#version 300 es
precision highp float;
in vec3 vColor;
in float vGlow;
in float vAlpha;
in float vFog;
in float vRadius;
flat in int vKind;
uniform float uHalo;
uniform float uInk;
uniform float uStrength;
uniform vec3 uBase;
out vec4 outColor;
void main() {
  vec2 p = (gl_PointCoord * 2.0 - 1.0) * vec2(1.0, -1.0);
  if (uHalo > 0.0) {
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float a = exp(-r2 * 5.0) * (1.0 - r2) * uHalo * vAlpha * (1.0 - vFog * 0.5) * uStrength;
    outColor = vec4(vColor * a, a * mix(0.55, 1.0, uInk));
    return;
  }
  p /= vRadius;
  float r = length(p);
  vec3 n;
  // The distance to the solid's edge (inside below 0), and its normal there.
  float edge;
  if (vKind == ${String(NODE.note)}) {
    // A note: a cut gem, four faces that catch the light differently.
    edge = (abs(p.x) + abs(p.y)) * 0.86 - 0.98;
    n = normalize(vec3(sign(p.x) * 0.55, sign(p.y) * 0.65, 0.62));
  } else if (vKind == ${String(NODE.dir)} || vKind == ${String(NODE.root)}) {
    // A folder: a ring, open in the middle; the project itself holds a ball.
    float tube = (r - 0.72) / 0.27;
    edge = (abs(tube) - 1.0) * 0.27;
    float bulge = sqrt(max(0.0, 1.0 - tube * tube));
    n = normalize(vec3(p / max(r, 0.001) * tube, bulge + 0.05));
    if (vKind == ${String(NODE.root)} && r < 0.43) {
      edge = r - 0.36;
      n = vec3(p / 0.36, sqrt(max(0.0, 1.0 - r * r / 0.13)));
    }
  } else if (vKind == ${String(NODE.core)}) {
    // A session: a ball inside a fine orbit.
    if (r > 0.74) {
      edge = abs(r - 0.9) - 0.07;
      n = vec3(0.0, 0.0, 1.0);
    } else {
      edge = r - 0.62;
      n = vec3(p / 0.62, sqrt(max(0.0, 1.0 - r * r / 0.3844)));
    }
  } else {
    edge = r - 1.0;
    n = vec3(p, sqrt(max(0.0, 1.0 - r * r)));
  }
  float soft = max(fwidth(edge), 0.0001);
  float cover = 1.0 - smoothstep(-soft, soft * 0.25, edge);
  if (cover < 0.02) discard;
  vec3 key = normalize(vec3(-0.45, 0.8, 0.6));
  float lit = max(0.0, (dot(n, key) + 0.35) / 1.35);
  float shine = pow(max(dot(n, normalize(key + vec3(0.0, 0.0, 1.0))), 0.0), 28.0);
  vec3 color = vColor * mix(0.42 + 0.72 * lit, 0.6 + 0.48 * lit, uInk);
  color += shine * mix(0.45, 0.35, uInk);
  color = mix(color, vColor * 1.08, vGlow * 0.6);
  color = mix(color, uBase, vFog * vFog * 0.45);
  float a = cover * vAlpha * uStrength;
  outColor = vec4(min(color, vec3(1.0)) * a, a);
}`;

/** A synapse: one strip per instance, bent like `curvePoint` (brainLayout.ts), facing the eye. */
export const RIBBON_VS = `#version 300 es
layout(location = 0) in vec3 aFrom;
layout(location = 1) in vec3 aTo;
layout(location = 2) in float aBend;
layout(location = 3) in vec3 aColor;
layout(location = 4) in float aAlpha;
layout(location = 5) in float aWidth;
uniform mat4 uMvp;
uniform vec2 uView;
uniform float uScale;
uniform float uPixel;
uniform float uStrength;
uniform vec3 uBase;
${FOG}
out vec4 vColor;
out float vSide;
out float vHalf;
vec3 along(float t) {
  vec3 middle = (aFrom + aTo) * 0.5 * (1.0 - aBend);
  float u = 1.0 - t;
  return u * u * aFrom + 2.0 * u * t * middle + t * t * aTo;
}
void main() {
  float t = float(gl_VertexID / 2) / ${String(CURVE_SEGMENTS)}.0;
  float side = float(gl_VertexID % 2) * 2.0 - 1.0;
  vec4 here = uMvp * vec4(along(t), 1.0);
  vec4 before = uMvp * vec4(along(max(0.0, t - 0.04)), 1.0);
  vec4 after = uMvp * vec4(along(min(1.0, t + 0.04)), 1.0);
  vec2 way = (after.xy / max(after.w, 0.01) - before.xy / max(before.w, 0.01)) * uView;
  float size = length(way);
  way = size > 0.0001 ? way / size : vec2(1.0, 0.0);
  // A little thinner toward its ends, so it grows out of its neurons; thin ones fade instead.
  float swell = 0.65 + 0.35 * sin(3.14159 * t);
  float wide = aWidth * swell * uScale / max(here.w, 0.05);
  float drawn = max(wide, 1.1 * uPixel);
  vHalf = drawn * 0.5 + uPixel;
  vSide = side * vHalf;
  here.xy += vec2(-way.y, way.x) * side * vHalf * 2.0 / uView * here.w;
  gl_Position = here;
  float fog = fogAt(here.w);
  float alpha = aAlpha * uStrength * min(1.0, 0.45 + 0.55 * wide / drawn) * (1.0 - fog * 0.75);
  vColor = vec4(mix(aColor, uBase, fog * 0.3), alpha);
}`;

export const RIBBON_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in float vSide;
in float vHalf;
uniform float uPixel;
out vec4 outColor;
void main() {
  float a = vColor.a * clamp((vHalf - abs(vSide)) / (uPixel * 1.2), 0.0, 1.0);
  outColor = vec4(vColor.rgb * a, a);
}`;

export const DUST_VS = `#version 300 es
layout(location = 0) in vec4 aSpeck;
uniform mat4 uMvp;
uniform float uScale;
uniform float uPixel;
uniform float uTime;
// The swarm's dust: a slow drift (0 holds still) and the places it makes room round.
uniform float uDrift;
uniform int uAvoidCount;
uniform vec3 uAvoid[${String(MAX_AVOID)}];
uniform float uAvoidRadius;
${SPIN}
${FOG}
out float vAlpha;
void main() {
  vec3 aPos = aSpeck.xyz;
  float seed = fract(sin(dot(aPos, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  vec3 p = aPos;
  if (uSpinOn > 0.5) p = spun(p, spinAt(p));
  if (uDrift > 0.0) {
    // Waves that run through the flock: neighbors move alike, so it flows instead of jittering.
    p += uDrift * vec3(
      sin(uTime * 0.9 + aPos.z * 6.0 + seed * 1.5),
      0.6 * sin(uTime * 0.7 + aPos.x * 5.0 + seed * 2.0),
      cos(uTime * 0.8 + aPos.x * 4.0 + aPos.y * 6.0));
  }
  for (int i = 0; i < ${String(MAX_AVOID)}; i++) {
    if (i >= uAvoidCount) break;
    vec3 d = p - uAvoid[i];
    float dist = length(d);
    if (dist < uAvoidRadius && dist > 0.0001) {
      p = uAvoid[i] + d / dist * (dist + (uAvoidRadius - dist) * 0.8);
    }
  }
  vec4 clip = uMvp * vec4(p, 1.0);
  gl_Position = clip;
  gl_PointSize = max(1.5 * uPixel, aSpeck.w * 0.0085 * uScale / clip.w);
  vAlpha = 1.0 - fogAt(clip.w) * 0.8;
}`;

export const DUST_FS = `#version 300 es
precision mediump float;
in float vAlpha;
uniform vec3 uColor;
uniform float uStrength;
out vec4 outColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float a = (1.0 - smoothstep(0.35, 1.0, dot(p, p))) * vAlpha * uStrength;
  outColor = vec4(uColor * a, a);
}`;
