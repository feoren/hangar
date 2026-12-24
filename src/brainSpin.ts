// The turning disc of the second brain in the vertex shader (ADR 0040): the same formula as
// `discAngle` (brainOrbits.ts), which turns the neurons, for the dust and the gas round them. Both
// drawings use it. `uSpinOn` 0 holds everything still.

import type { DiscSpin } from "./brainOrbits";

export const SPIN = `
uniform float uSpinOn;
uniform vec3 uSpinAxis;
// Inner and outer rate, then the band between them.
uniform vec4 uSpinRates;
uniform float uSpinTime;
// The density wave: core, pattern, winding, crowd; then arms (0 for none) and where it sets in.
uniform vec4 uWave;
uniform vec3 uWaveBand;
float crowdPhase(float phase, float crowd) {
  // Some drivers take the angle of (-0, 1) for a half turn.
  if (crowd == 0.0) return phase;
  return phase - 2.0 * atan(crowd * sin(phase), 1.0 + crowd * cos(phase));
}
/** The angle p has turned by, and how much of an arm it is in then: 0 between them, 1 amid one. */
vec2 spinAt(vec3 p) {
  if (uSpinOn < 0.5) return vec2(0.0, 0.5);
  vec3 radial = p - dot(p, uSpinAxis) * uSpinAxis;
  float r = length(radial);
  if (uWaveBand.x < 0.5) {
    float core = 1.0 - smoothstep(uSpinRates.z, uSpinRates.w, r);
    return vec2(mix(uSpinRates.y, uSpinRates.x, core) * uSpinTime, 0.5);
  }
  float rate = uSpinRates.x / pow(1.0 + r * r / (uWave.x * uWave.x), 0.75);
  float crowd = uWave.w * smoothstep(uWaveBand.y, uWaveBand.z, r);
  vec3 u = normalize(vec3(uSpinAxis.y, -uSpinAxis.x, 0.0));
  float arm = -uWave.z * log(max(0.001, r / uWave.x));
  float here = r < 0.00001 ? 0.0 : atan(dot(radial, cross(uSpinAxis, u)), dot(radial, u));
  float start = uWaveBand.x * (here - arm);
  float even = crowdPhase(start, -crowd) + uWaveBand.x * (rate - uWave.y) * uSpinTime;
  float now = crowdPhase(even, crowd);
  return vec2(uWave.y * uSpinTime + (now - start) / uWaveBand.x, 0.5 + 0.5 * cos(now));
}
vec3 spun(vec3 p, float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return p * c + cross(uSpinAxis, p) * s + uSpinAxis * dot(uSpinAxis, p) * (1.0 - c);
}`;

/** Hands `disc` at `time` to a program with `SPIN` in it. */
export function sendDisc(
  gl: WebGL2RenderingContext,
  at: (name: string) => WebGLUniformLocation | null,
  disc: DiscSpin | null,
  time: number,
): void {
  gl.uniform1f(at("uSpinOn"), disc === null ? 0 : 1);
  if (disc === null) return;
  const { axis, wave } = disc;
  gl.uniform3f(at("uSpinAxis"), axis[0], axis[1], axis[2]);
  gl.uniform4f(at("uSpinRates"), disc.inner, disc.outer, disc.coreIn, disc.coreOut);
  gl.uniform1f(at("uSpinTime"), time);
  gl.uniform4f(
    at("uWave"),
    wave?.core ?? 1,
    wave?.pattern ?? 0,
    wave?.winding ?? 0,
    wave?.crowd ?? 0,
  );
  gl.uniform3f(at("uWaveBand"), wave?.arms ?? 0, wave?.from ?? 0, wave?.full ?? 1);
}
