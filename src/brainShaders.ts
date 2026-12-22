// The second brain's shaders (ADR 0040, "A digital model"): the body as dark or pale glass with
// traced edges, the neurons as flat lights on point sprites, the synapses as ribbons with a real
// width, the soft halos and the dust. Colors go out with premultiplied alpha; what glows covers a
// little less than it shines, so light adds up gently, and gas covers all of it, so it never burns
// out to white. brainRender.ts compiles them and feeds their uniforms.

import { MATERIALS } from "./brainMesh";

/** Places the dust keeps away from at most (the shader's array). */
export const MAX_AVOID = 8;
/** Segments of one drawn synapse; enough for a smooth arc at the brain's size. */
export const CURVE_SEGMENTS = 14;
/** Kinds of nodes, by `aKind`: what each neuron and sprite looks like. */
export const NODE = { file: 0, note: 1, dir: 2, root: 3, core: 4, spark: 5 } as const;
/** How the body's surface is drawn, by `uPattern` (brainStage.ts `BrainSurface`). */
export const PATTERNS = {
  plain: 0,
  hatch: 1,
  scan: 2,
  contour: 3,
  thermal: 4,
  grid: 5,
  dots: 6,
} as const;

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
out vec3 vPlace;
out vec3 vOwn;
out float vCrease;
out float vAlpha;
out float vFog;
flat out float vShines;
flat out float vTrace;
flat out float vSeam;
void main() {
  // The pattern sticks to the surface, so it lies on the body's own places, not on the world's.
  vPlace = aPos * (uFlock > 0.5 ? aPose.z : 1.0);
  vOwn = aNormal;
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
  // Leaves lie so close that every edge of theirs would be a tangle.
  vTrace = material == ${String(MATERIALS.indexOf("leaf"))} ? 0.55 : 1.0;
  // A rock is dented all over; outlined, its dents would read as holes.
  vSeam = material == ${String(MATERIALS.indexOf("stone"))} ? 0.25 : 1.0;
  vNormal = mat3(uView) * normal;
  vEye = -(uView * vec4(world, 1.0)).xyz;
  vCrease = aCrease;
  vAlpha = aAlpha;
  vFog = fogAt(clip.w);
}`;

/**
 * The body's shape without its colors, drawn into a picture of its own before the body: where each
 * pixel's surface looks (red, green) and how far away it is (blue, alpha). `BODY_FS` finds the
 * edges in it, so every body is traced without a single line in its mesh.
 */
export const SHAPE_FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vEye;
in float vFog;
out vec4 outShape;
void main() {
  vec3 n = normalize(vNormal);
  if (dot(n, vEye) < 0.0) n = -n;
  float far = min(vFog, 0.9999) * 255.0;
  outShape = vec4(n.xy * 0.5 + 0.5, floor(far) / 255.0, fract(far));
}`;

export const BODY_FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vEye;
in vec3 vColor;
in vec3 vPlace;
in vec3 vOwn;
in float vCrease;
in float vAlpha;
in float vFog;
flat in float vShines;
flat in float vTrace;
flat in float vSeam;
uniform highp sampler2D uShape;
uniform float uNear;
uniform float uFar;
uniform float uInk;
uniform vec3 uBase;
uniform vec4 uRim;
uniform vec4 uSeam;
uniform float uFill;
uniform float uEdge;
uniform float uOpacity;
uniform float uSolid;
uniform float uPixel;
uniform int uPattern;
uniform vec3 uCold;
uniform vec3 uHot;
out vec4 outColor;

vec4 shapeAt(vec2 off) {
  ivec2 at = clamp(ivec2(gl_FragCoord.xy + off), ivec2(0), textureSize(uShape, 0) - 1);
  return texelFetch(uShape, at, 0);
}
float depthOf(vec4 shape) {
  return (shape.b + shape.a / 255.0) * (uFar - uNear);
}
vec3 lookOf(vec4 shape) {
  vec2 n = shape.rg * 2.0 - 1.0;
  return vec3(n, sqrt(max(0.0, 1.0 - dot(n, n))));
}
/**
 * How much of an edge runs through this pixel: a step in depth, seen from its near side only so
 * the line stays thin, or a bend of the surface. Four pairs of neighbors together make it smooth.
 */
float traced() {
  vec4 here = shapeAt(vec2(0.0));
  float depth = depthOf(here);
  vec3 look = lookOf(here);
  float step = 0.0;
  float bend = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 off = i == 0 ? vec2(1.0, 0.0) : i == 1 ? vec2(0.0, 1.0)
      : i == 2 ? vec2(0.71, 0.71) : vec2(0.71, -0.71);
    vec4 a = shapeAt(off * uPixel);
    vec4 b = shapeAt(-off * uPixel);
    step += smoothstep(0.012, 0.04, depthOf(a) + depthOf(b) - 2.0 * depth);
    bend += smoothstep(0.1, 0.55, max(1.0 - dot(look, lookOf(a)), 1.0 - dot(look, lookOf(b))));
  }
  return clamp(max(step, bend) * 0.4, 0.0, 1.0);
}
/** A thin line at every whole number of \`level\`; where they would lie too close, none at all. */
float lineAt(float level) {
  float width = max(fwidth(level), 0.0001);
  float line = 1.0 - smoothstep(0.35, 1.25, abs(fract(level - 0.5) - 0.5) / width);
  return line * (1.0 - smoothstep(0.12, 0.3, width));
}
void main() {
  vec3 n = normalize(vNormal);
  vec3 eye = normalize(vEye);
  float facing = abs(dot(n, eye));
  float lit = max(0.0, (dot(n, normalize(vec3(-0.45, 0.8, 0.6))) + 0.3) / 1.3);
  float edge = pow(1.0 - facing, 2.6);
  float shade = 1.0 - vCrease * 0.5;
  // Glass over the ground: a little of the material's color, by the light only as far as the form
  // needs it. On paper the shaded side is the one that carries the color.
  float tint = mix((0.4 + 0.75 * lit) * shade, 0.5 + 0.7 * (1.0 - lit) + 0.35 * vCrease, uInk);
  vec3 color = mix(uBase, vColor, clamp(uFill * tint, 0.0, 1.0));
  vec3 lineColor = mix(vColor, mix(uRim.rgb, uSeam.rgb, uInk), 0.4);
  vec3 own = normalize(vOwn);
  float drawn = 0.0;
  if (uPattern == ${String(PATTERNS.hatch)}) {
    // Pen strokes: one set of lines in the half shade, a second across it in the deep shade. On
    // dark paper it is chalk: the strokes lie where the light falls, and the shade stays dark.
    float chalk = 1.0 - step(0.35, dot(uBase, vec3(0.3333)));
    float bright = (0.45 + 0.6 * lit) * shade;
    float tone = mix(bright, 1.42 - bright, chalk);
    vec2 at = gl_FragCoord.xy / uPixel;
    float one = abs(fract((at.x + at.y) / 5.0) - 0.5) * 2.0;
    float two = abs(fract((at.x - at.y) / 5.0) - 0.5) * 2.0;
    float ink = smoothstep(0.0, 0.5, (0.86 - tone) * 1.5 - one * 0.85)
              + smoothstep(0.0, 0.5, (0.6 - tone) * 1.7 - two * 0.85);
    color = mix(color, lineColor, clamp(ink, 0.0, 1.0) * uSeam.a * 0.7);
  } else if (uPattern == ${String(PATTERNS.scan)}) {
    float row = 0.5 + 0.5 * sin(gl_FragCoord.y / uPixel * 2.0944);
    color = mix(uBase, color, 0.45 + 0.75 * row);
  } else if (uPattern == ${String(PATTERNS.contour)}) {
    // Lines of equal height, as on a map; a level face would be one big line, so it gets a grid.
    float level = smoothstep(0.5, 0.93, abs(own.y));
    drawn = max(lineAt(vPlace.y * 30.0) * (1.0 - level),
                max(lineAt(vPlace.x * 15.0), lineAt(vPlace.z * 15.0)) * level * 0.7);
  } else if (uPattern == ${String(PATTERNS.grid)}) {
    vec3 across = 1.0 - smoothstep(vec3(0.5), vec3(0.9), abs(own));
    drawn = max(lineAt(vPlace.x * 18.0) * across.x,
                max(lineAt(vPlace.y * 18.0) * across.y, lineAt(vPlace.z * 18.0) * across.z));
  } else if (uPattern == ${String(PATTERNS.dots)}) {
    vec3 at = vPlace * 34.0;
    vec3 wide = fwidth(at);
    vec3 axis = abs(own);
    vec2 cell = axis.y > max(axis.x, axis.z) ? at.xz : axis.x > axis.z ? at.zy : at.xy;
    float width = max(wide.x, max(wide.y, wide.z));
    float away = length(fract(cell) - 0.5);
    drawn = (1.0 - smoothstep(0.2 - width, 0.2 + width, away))
      * (1.0 - smoothstep(0.2, 0.45, width)) * 1.6;
  } else if (uPattern == ${String(PATTERNS.thermal)}) {
    // A thermal camera: warm where the surface faces the eye, cold along the edge and in folds.
    float warmth = clamp(facing * 0.75 + lit * 0.35 - vCrease * 0.45, 0.0, 1.0);
    vec3 heat = mix(uCold, vColor, smoothstep(0.0, 0.55, warmth));
    heat = mix(heat, uHot, smoothstep(0.6, 1.1, warmth) * 0.4);
    color = mix(uBase, heat, uFill);
  }
  // A fold is outlined like a coast on a map, with a breath of the seam's color inside, not
  // shaded softly: that is what made it look like flesh.
  float coast = abs(vCrease - 0.62) / max(fwidth(vCrease), 0.0001);
  float seam = max(1.0 - smoothstep(0.5, 1.5, coast), smoothstep(0.56, 0.68, vCrease) * 0.28);
  color = mix(color, uSeam.rgb, seam * uSeam.a * vSeam);
  // Windows, lamps and the sun shine by themselves, yet stay below the neurons.
  color = mix(color, mix(uBase, vColor, 0.62), vShines);
  float line = max(traced() * uEdge * vTrace, clamp(drawn, 0.0, 1.0) * uEdge * 0.45);
  // The rim: light round a dark body, a drawn outline round one on paper.
  color = mix(color + uRim.rgb * edge * uRim.a * 0.6, mix(color, uRim.rgb, edge * uRim.a), uInk);
  color = mix(color, lineColor, line);
  float far = vFog * vFog;
  color = mix(color, uBase, far * mix(0.6, 0.5, uInk));
  float alpha = mix(mix(vAlpha * 0.85, 1.0, max(edge, line * 0.7)), 1.0, uSolid) * uOpacity;
  outColor = vec4(min(color, vec3(1.0)) * alpha, alpha);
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
uniform float uPixel;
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
  // Shown on a raster of small lights, the same for every puff, so the cloud reads as a picture
  // on a display and leaves the brightest places to the neurons.
  float cell = length(fract(gl_FragCoord.xy / (uPixel * 4.0)) - 0.5);
  a *= mix(0.3, 0.8, 1.0 - smoothstep(0.24, 0.5, cell));
  if (vDensity < 0.0) {
    vec3 shade = mix(uBase * 0.45, mix(uBase, vColor, 0.4), uInk);
    outColor = vec4(shade * a, a);
    return;
  }
  vec3 color = vColor * mix(0.7 + 0.75 * cloud, 1.12 - 0.3 * cloud, uInk);
  // On a dark stage a puff covers all it lights: many over each other approach their own dimmed
  // color instead of white, which would outshine the neurons in the middle of the cloud.
  outColor = vec4(min(color, vec3(1.0)) * a * mix(0.8, 1.0, uInk), a);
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
  // The distance to the sign's edge (inside below 0), and how near its middle: a light has no
  // shaded side, it is only brightest in the middle.
  float edge;
  float heart = 1.0 - r;
  if (vKind == ${String(NODE.note)}) {
    // A note: a diamond.
    edge = (abs(p.x) + abs(p.y)) * 0.86 - 0.98;
    heart = -edge;
  } else if (vKind == ${String(NODE.dir)} || vKind == ${String(NODE.root)}) {
    // A folder: a ring, open in the middle; the project itself holds a dot.
    edge = abs(r - 0.74) - 0.21;
    heart = 0.35;
    if (vKind == ${String(NODE.root)} && r < 0.43) {
      edge = r - 0.34;
      heart = 1.0;
    }
  } else if (vKind == ${String(NODE.core)}) {
    // A session: a dot inside a fine orbit.
    edge = r > 0.74 ? abs(r - 0.9) - 0.07 : r - 0.6;
    heart = r > 0.74 ? 0.35 : 1.0 - r / 0.6;
  } else {
    edge = r - 1.0;
  }
  float soft = max(fwidth(edge), 0.0001);
  float cover = 1.0 - smoothstep(-soft, soft * 0.25, edge);
  if (cover < 0.02) discard;
  heart = smoothstep(0.1, 0.85, heart);
  vec3 color = mix(mix(vColor, vec3(1.0), heart * 0.55), vColor * (1.0 - 0.25 * heart), uInk);
  color = mix(color, vColor * 1.08, vGlow * 0.4);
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
