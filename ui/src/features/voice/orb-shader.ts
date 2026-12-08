/**
 * WebGL2 GLSL ES 3.00 shaders for Hobkin's fluid refractive & diffractive Voice Orb.
 *
 * Evolves ~/Poetry/orb's mint / ice / iris / pearl aesthetic into:
 * - True 3-channel optical chromatic refraction / spectral diffraction (R/G/B separated IORs)
 * - Volumetric 3D domain-warped fluid plasma filaments and internal caustics
 * - Depth-sorted dual 3D orbital energy rings with luminous traveling comet sparks
 * - 44 floating 3D energy motes & wisps reacting to listening / thinking / speaking / paused states
 * - Diffractive harmonic acoustic wave ribbons pulsing through the outer atmosphere
 */

export const ORB_VERTEX_SHADER = `#version 300 es
precision highp float;

const vec2 VERTS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);

out vec2 vUv;

void main() {
  vec2 pos = VERTS[gl_VertexID];
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`

export const ORB_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform float uIgnition;    // 0..1 entrance bloom wave
uniform float uInputEnergy; // 0..1 user voice level
uniform float uOutputEnergy;// 0..1 assistant voice level
uniform float uBass;        // 0..1 low-frequency energy
uniform float uMid;         // 0..1 mid-frequency energy
uniform float uTreble;      // 0..1 high-frequency energy
uniform float uListening;   // 0..1 state weight
uniform float uThinking;    // 0..1 state weight
uniform float uSpeaking;    // 0..1 state weight
uniform float uPaused;      // 0..1 state weight
uniform float uConnecting;  // 0..1 state weight
uniform float uStill;       // 0..1 reduced motion weight

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

// Core light palette inspired by ~/Poetry/orb, expanded with prismatic spectral warmth
const vec3 C_MINT  = vec3(0.46, 0.98, 0.80);
const vec3 C_CYAN  = vec3(0.32, 0.90, 1.00);
const vec3 C_ICE   = vec3(0.66, 0.88, 1.00);
const vec3 C_IRIS  = vec3(0.64, 0.56, 1.00);
const vec3 C_ROSE  = vec3(0.95, 0.56, 0.92);
const vec3 C_PEARL = vec3(0.96, 0.99, 1.00);
const vec3 C_ABYSS = vec3(0.014, 0.032, 0.068);

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

// Fast smooth 3D gyroid field — silky, organic, zero grid artifacts
float gyroid(vec3 p) {
  return dot(sin(p), cos(p.yzx));
}

// Domain-warped volumetric fluid energy density inside the sphere
float fluidField(vec3 p, float t, float swirl, float energy) {
  vec3 q = p;
  q.xz *= rot2(t * (0.28 + swirl * 0.45));
  q.xy *= rot2(t * 0.17 + sin(t * 0.31) * 0.25);

  float g1 = gyroid(q * 2.75 + vec3(0.0, t * 0.65, -t * 0.42));
  vec3 warp = vec3(
    gyroid(q * 2.1 + vec3(g1 * 0.85, t * 0.4, 1.3)),
    gyroid(q * 2.1 + vec3(-1.7, g1 * 0.85, -t * 0.35)),
    gyroid(q * 2.1 + vec3(t * 0.33, 2.4, g1 * 0.85))
  );

  float g2 = gyroid(q * 4.4 + warp * (0.72 + energy * 0.55) - vec3(t * 0.55, 0.0, t * 0.48));
  float g3 = gyroid(q * 7.6 - warp * 0.52 + vec3(0.0, -t * 0.9, t * 0.3));

  // Crisp luminous silk ribbons + fine caustic veins
  float ribbons = exp(-abs(g1 * 0.58 + g2 * 0.42) * (3.2 - energy * 0.8));
  float veins = exp(-abs(g2 * 0.7 + g3 * 0.35) * 5.2) * (0.55 + energy * 0.75);
  return ribbons * 0.82 + veins * 0.65;
}

// Spectral diffraction rainbow tint driven by optical phase
vec3 spectralDiffraction(float phase) {
  vec3 prism = 0.54 + 0.46 * cos(TAU * (phase + vec3(0.0, 0.33, 0.67)));
  return mix(prism, mix(C_MINT, C_IRIS, 0.5 + 0.5 * sin(phase * TAU)), 0.38);
}

// Organic surface heightfield that makes the glass orb breathe and ripple like living fluid
float surfaceRipple(vec3 n, float t, float bass, float mid, float treble) {
  float wave1 = gyroid(n * 2.6 + vec3(t * 0.55, -t * 0.42, t * 0.31));
  float wave2 = gyroid(n * 5.1 - vec3(t * 0.85, t * 0.62, -t * 0.54));
  return wave1 * (0.022 + bass * 0.048 + mid * 0.024) + wave2 * (0.008 + treble * 0.026);
}

// 3D point on a tilted, undulating orbital ring
vec3 orbitPoint(float angle, float radius, float tiltX, float tiltZ, float t, float energy) {
  float wobble = sin(angle * 3.0 - t * 2.1) * (0.025 + energy * 0.055);
  vec3 p = vec3(cos(angle) * (radius + wobble), sin(angle * 2.0 + t * 1.4) * (0.03 + energy * 0.04), sin(angle) * (radius + wobble));
  p.yz *= rot2(tiltX);
  p.xy *= rot2(tiltZ);
  return p;
}

// Renders one depth half (frontOnly = +1.0 for z >= 0, -1.0 for z < 0) of a glowing 3D orbital plasma ring
vec3 drawOrbitRing(vec2 uv, float radius, float tiltX, float tiltZ, float speed, float t, float energy, float frontSign, vec3 colA, vec3 colB) {
  vec3 acc = vec3(0.0);
  const int STEPS = 56;
  float minDist = 10.0;
  float bestAngle = 0.0;
  float bestZ = 0.0;

  for (int i = 0; i < STEPS; i++) {
    float a = (float(i) / float(STEPS)) * TAU;
    vec3 p = orbitPoint(a, radius, tiltX, tiltZ, t, energy);
    if (p.z * frontSign < -0.02) continue;
    float d = length(uv - p.xy);
    if (d < minDist) {
      minDist = d;
      bestAngle = a;
      bestZ = p.z;
    }
  }

  // Refine closest segment around bestAngle for razor-smooth glass-filament curves
  for (int j = -3; j <= 3; j++) {
    float a = bestAngle + (float(j) / float(STEPS)) * TAU * 0.25;
    vec3 p = orbitPoint(a, radius, tiltX, tiltZ, t, energy);
    if (p.z * frontSign < -0.01) continue;
    float d = length(uv - p.xy);
    if (d < minDist) {
      minDist = d;
      bestAngle = a;
      bestZ = p.z;
    }
  }

  float depthFade = smoothstep(-0.6, 0.7, bestZ);
  float lineCore = exp(-minDist * (175.0 - energy * 28.0));
  float lineGlow = exp(-minDist * (26.0 - energy * 5.0)) * 0.42;
  float colorWave = 0.5 + 0.5 * sin(bestAngle * 2.0 - t * 1.2);
  vec3 ringColor = mix(colA, colB, colorWave);

  // Subtle chromatic edge fringe on the orbital filament
  vec3 prism = spectralDiffraction(bestAngle / TAU + t * 0.08);
  acc += (ringColor * (lineCore * 1.15 + lineGlow) + prism * lineGlow * 0.35) * (0.45 + depthFade * 0.65);

  // Traveling luminous comet spark + plasma wake along the ring
  float cometAngle = mod(t * speed, TAU);
  for (int k = 0; k < 12; k++) {
    float frac = float(k) / 11.0;
    float a = cometAngle - frac * 0.92;
    vec3 p = orbitPoint(a, radius, tiltX, tiltZ, t, energy);
    if (p.z * frontSign < 0.0) continue;
    float d = length(uv - p.xy);
    float tailWeight = pow(1.0 - frac, 2.2);
    float spark = exp(-d * (65.0 + frac * 55.0)) * tailWeight;
    float halo = exp(-d * 18.0) * tailWeight * 0.38;
    acc += mix(C_PEARL, colA, frac) * (spark * 1.4 + halo * (0.7 + energy * 0.8));
  }

  return acc;
}

// Renders depth-sorted 3D floating luminous energy motes & wisps drifting around the orb
vec3 drawFloatingParticles(vec2 uv, float t, float energy, float listening, float thinking, float speaking, float paused, float frontSign) {
  vec3 acc = vec3(0.0);
  const int COUNT = 44;

  for (int i = 0; i < COUNT; i++) {
    float fi = float(i);
    float seed1 = fract(sin(fi * 127.1 + 311.7) * 43758.5453);
    float seed2 = fract(sin(fi * 269.5 + 183.3) * 43758.5453);
    float seed3 = fract(sin(fi * 419.2 + 71.9)  * 43758.5453);

    float speed = (0.14 + seed1 * 0.24) * (1.0 + thinking * 0.95 + speaking * 0.55 - paused * 0.65);
    float phi = seed2 * TAU + t * speed * (seed3 > 0.5 ? 1.0 : -1.0);
    float theta = acos(clamp(1.0 - 2.0 * seed3, -0.98, 0.98)) + sin(t * (0.35 + seed1 * 0.4) + fi) * 0.35;

    // Breathing radial orbit: pulls gently inward when listening, expands in waves when speaking
    float baseR = 0.50 + seed1 * 0.42;
    float pull = -listening * (0.04 + energy * 0.10) + speaking * (0.03 + energy * 0.14) * sin(t * 2.2 - fi * 0.4);
    float r = baseR + pull + sin(t * (0.6 + seed2 * 0.7) + fi * 1.3) * 0.055;

    vec3 p = vec3(
      r * sin(theta) * cos(phi),
      r * cos(theta) * 0.86 + sin(t * 0.5 + fi) * 0.04,
      r * sin(theta) * sin(phi)
    );

    if (p.z * frontSign < 0.0) continue;

    // Subtle perspective projection
    float persp = 1.0 / (2.35 - p.z * 0.55);
    vec2 proj = p.xy * persp * 2.15;
    float d = length(uv - proj);

    float twinkle = 0.45 + 0.55 * sin(t * (1.6 + seed2 * 2.8) + fi * 2.7);
    float size = mix(115.0, 210.0, seed3) / (1.0 + energy * 0.45);
    float core = exp(-d * size);
    float bokeh = exp(-d * (size * 0.22)) * 0.32;

    vec3 col = mix(C_MINT, C_ICE, seed1);
    col = mix(col, C_IRIS, seed2 * (0.45 + thinking * 0.45));
    col = mix(col, C_PEARL, core * 0.65);

    float depthVis = smoothstep(-0.9, 0.85, p.z);
    float amp = (0.32 + twinkle * 0.68) * (0.55 + energy * 0.75) * (1.0 - paused * 0.45);
    acc += col * (core * 1.1 + bokeh) * depthVis * amp;
  }

  return acc;
}

// Flowing diffractive sound-field ribbons extending through the atmosphere
vec3 drawSoundRibbons(vec2 uv, float t, float energy, float bass, float mid, float treble, float paused) {
  vec3 acc = vec3(0.0);
  float xEnv = pow(max(0.0, 1.0 - (uv.x * uv.x) / 0.92), 1.85);
  if (xEnv <= 0.001) return acc;

  for (int i = 0; i < 5; i++) {
    float fi = float(i) - 2.0;
    float freq = 5.4 + float(i) * 0.95;
    float wave = sin(uv.x * freq - t * (1.8 + float(i) * 0.18) + fi * 0.55);
    float overtone = sin(uv.x * 13.5 + t * 2.4 + fi * 0.9) * (0.18 + treble * 0.45);
    float amp = (0.022 + energy * 0.14 + bass * 0.09 + mid * 0.05) * (1.0 - paused * 0.68);
    float y = (wave + overtone) * amp * xEnv + fi * (0.016 + energy * 0.016);

    float d = abs(uv.y - y);
    float sharp = exp(-d * (145.0 - energy * 30.0));
    float bloom = exp(-d * 24.0) * (0.14 + energy * 0.24);
    vec3 tint = mix(C_MINT, mix(C_ICE, C_IRIS, smoothstep(-0.7, 0.7, uv.x)), 0.5 + 0.5 * sin(uv.x * 2.4 + fi));
    // Chromatic fringe along the ribbon crest
    vec3 fringe = spectralDiffraction(uv.x * 0.45 + t * 0.12 + fi * 0.08);
    acc += (tint * (sharp * 0.42 + bloom) + fringe * bloom * 0.28) * xEnv;
  }
  return acc * (0.35 + energy * 0.85);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution) / min(uResolution.x, uResolution.y) * 2.0;
  float r = length(uv);
  float t = uTime * (1.0 - uStill * 0.92);

  float combinedEnergy = clamp(max(uOutputEnergy * 1.15, uInputEnergy * 0.95), 0.0, 1.0);
  float activeEnergy = mix(combinedEnergy, 0.06, uPaused);
  float swirl = uThinking * 1.0 + uSpeaking * 0.55 + uConnecting * 0.45;

  // Dynamic state-tinted palette anchors
  vec3 primaryLight = mix(C_MINT, C_CYAN, uListening * 0.45 + uSpeaking * 0.3);
  primaryLight = mix(primaryLight, C_IRIS, uThinking * 0.58);
  primaryLight = mix(primaryLight, C_ICE * 0.78, uPaused * 0.65);

  vec3 secondaryLight = mix(C_IRIS, C_ROSE, uSpeaking * 0.32 + uThinking * 0.35);
  secondaryLight = mix(secondaryLight, C_ICE, uListening * 0.42 + uPaused * 0.5);

  vec3 color = vec3(0.0);

  // 1. Wide luminous atmospheric glow + subtle refractive caustic mist
  float auraWave = 0.5 + 0.5 * gyroid(vec3(uv * 2.2, t * 0.35));
  float outerAura = exp(-r * r * (2.25 - activeEnergy * 0.45));
  vec3 auraCol = mix(primaryLight, secondaryLight, 0.4 + 0.35 * sin(atan(uv.y, uv.x) * 2.0 - t * 0.4));
  color += auraCol * outerAura * (0.20 + activeEnergy * 0.24 + uIgnition * 0.22 + auraWave * 0.05) * (1.0 - uPaused * 0.45);

  // Entrance ignition diffraction ring
  if (uIgnition > 0.005) {
    float waveR = mix(0.28, 0.96, 1.0 - uIgnition);
    float ringD = abs(r - waveR);
    float ring = exp(-ringD * 46.0) * uIgnition;
    color += spectralDiffraction(r * 1.6 + t * 0.2) * ring * 0.85;
  }

  // Speaking acoustic diffraction halo pulse
  if (uSpeaking > 0.02 && activeEnergy > 0.04) {
    float pulsePhase = fract(t * 0.75);
    float pulseR = mix(0.46, 0.95, pulsePhase);
    float pulseD = abs(r - pulseR);
    float pulse = exp(-pulseD * 40.0) * (1.0 - pulsePhase) * uSpeaking * activeEnergy;
    color += spectralDiffraction(pulsePhase + atan(uv.y, uv.x) / TAU) * pulse * 0.42;
  }

  // 2. Acoustic sound ribbons in the atmosphere
  color += drawSoundRibbons(uv, t, activeEnergy, uBass, uMid, uTreble, uPaused);

  // 3. Back halves of dual 3D orbital energy rings + far floating energy particles
  float orbRadius = 0.445 + sin(t * 1.55) * 0.009 + uBass * 0.036 + activeEnergy * 0.018;
  color += drawOrbitRing(uv, orbRadius * 1.46, 0.98 + sin(t * 0.37) * 0.16, -0.34 + sin(t * 0.29) * 0.14, 0.82 + swirl * 0.55, t, activeEnergy, -1.0, primaryLight, secondaryLight) * (0.58 - uPaused * 0.25);
  color += drawOrbitRing(uv, orbRadius * 1.66, 1.24 + cos(t * 0.31) * 0.18, 0.48 + cos(t * 0.23) * 0.12, -0.62 - swirl * 0.45, t + 1.9, activeEnergy, -1.0, C_ICE, C_IRIS) * (0.36 - uPaused * 0.18);
  color += drawFloatingParticles(uv, t, activeEnergy, uListening, uThinking, uSpeaking, uPaused, -1.0);

  // 4. Liquid-Crystal Refractive & Diffractive Sphere
  float edgeMask = 0.0;
  // Soft organic silhouette perturbation from fluid harmonics
  vec2 dir2 = r > 0.0001 ? uv / r : vec2(0.0, 1.0);
  float angle = atan(uv.y, uv.x);
  float silhouetteRipple =
    sin(angle * 3.0 - t * 1.9) * (0.004 + uBass * 0.014) +
    cos(angle * 5.0 + t * 2.6) * (0.002 + uMid * 0.009) +
    sin(angle * 8.0 - t * 3.8) * (uTreble * 0.006);
  float localRadius = orbRadius + silhouetteRipple * (1.0 - uPaused * 0.75);

  float distFromEdge = localRadius - r;
  edgeMask = smoothstep(-0.012, 0.012, distFromEdge);

  if (edgeMask > 0.001) {
    vec2 sp = uv / max(localRadius, 0.001);
    float sp2 = min(dot(sp, sp), 0.9995);
    float z = sqrt(1.0 - sp2);
    vec3 N0 = normalize(vec3(sp, z));

    // Perturb optical normal using analytic finite differences of 3D fluid surface ripple
    float eps = 0.03;
    float h0 = surfaceRipple(N0, t, uBass, uMid, uTreble);
    float hx = surfaceRipple(normalize(N0 + vec3(eps, 0.0, 0.0)), t, uBass, uMid, uTreble);
    float hy = surfaceRipple(normalize(N0 + vec3(0.0, eps, 0.0)), t, uBass, uMid, uTreble);
    vec3 grad = vec3(hx - h0, hy - h0, 0.0) / eps;
    vec3 N = normalize(N0 - grad * (0.28 + activeEnergy * 0.36));

    vec3 V = vec3(0.0, 0.0, 1.0);
    float NdotV = max(dot(N, V), 0.0);
    float fresnel = pow(1.0 - NdotV, 2.8);
    float sharpFresnel = pow(1.0 - NdotV, 5.2);

    // Chromatic Dispersion / Spectral Diffraction: trace 3 separated refracted rays (R, G, B)
    vec3 rayR = refract(-V, N, 1.0 / 1.26);
    vec3 rayG = refract(-V, N, 1.0 / 1.34);
    vec3 rayB = refract(-V, N, 1.0 / 1.44);

    // Volumetric raymarch through the swirling internal energy plasma (6 steps, R/G/B offset!)
    float volR = 0.0;
    float volG = 0.0;
    float volB = 0.0;
    float causticAcc = 0.0;

    for (int s = 0; s < 6; s++) {
      float depth = 0.14 + float(s) * 0.24;
      float weight = (1.0 - float(s) / 6.8) * 0.34;
      vec3 pR = N0 * 0.85 + rayR * depth;
      vec3 pG = N0 * 0.85 + rayG * depth;
      vec3 pB = N0 * 0.85 + rayB * depth;

      float fR = fluidField(pR, t, swirl, activeEnergy);
      float fG = fluidField(pG, t, swirl, activeEnergy);
      float fB = fluidField(pB, t, swirl, activeEnergy);

      volR += fR * weight;
      volG += fG * weight;
      volB += fB * weight;
      causticAcc += pow(max(0.0, fG), 2.4) * weight;
    }

    // Deep abyssal-sapphire glass interior base
    vec3 lightDir = normalize(vec3(-0.42, 0.58, 0.70));
    float diffuse = 0.5 + 0.5 * dot(N, lightDir);
    vec3 interior = mix(C_ABYSS, vec3(0.04, 0.14, 0.22), diffuse * 0.65);

    // Combine dispersed volumetric channels into prismatic liquid-light filaments
    vec3 dispersedPlasma = vec3(
      volR * (primaryLight.r * 0.65 + secondaryLight.r * 0.55 + 0.15),
      volG * (primaryLight.g * 0.88 + C_ICE.g * 0.35),
      volB * (secondaryLight.b * 0.78 + C_CYAN.b * 0.50)
    );
    // Prismatic rainbow separation where R/G/B diverge across curved glass caustics
    vec3 spectralShift = vec3(
      max(0.0, volR - volG),
      max(0.0, volG - volB) * 0.8 + max(0.0, volG - volR) * 0.5,
      max(0.0, volB - volR)
    ) * (1.35 + activeEnergy * 1.45);

    interior += dispersedPlasma * (0.95 + activeEnergy * 0.75) * (1.0 - uPaused * 0.35);
    interior += spectralShift * 0.85;

    // Hot luminous inner heart shifting organically
    vec2 heartPos = vec2(sin(t * 0.57) * 0.22, cos(t * 0.43) * 0.18);
    float heartGlow = exp(-dot(sp - heartPos, sp - heartPos) * (3.2 - activeEnergy * 0.8));
    interior += mix(primaryLight, C_PEARL, 0.45) * heartGlow * (0.28 + activeEnergy * 0.42 + uIgnition * 0.3);

    // Bright internal caustic pearls
    interior += C_PEARL * causticAcc * (0.26 + activeEnergy * 0.45);

    // Thin-film chromatic diffraction rim (iridescent glass dispersion around the perimeter!)
    float rimPhase = atan(N.y, N.x) / TAU + fresnel * 0.58 - t * 0.14 + h0 * 1.8;
    vec3 diffractionRim = spectralDiffraction(rimPhase);
    interior += diffractionRim * fresnel * (0.85 + activeEnergy * 0.65 + uSpeaking * 0.25);
    interior += C_PEARL * sharpFresnel * (0.72 + activeEnergy * 0.45);

    // Curved optical glass specular highlights (top-left primary + bottom-right refracted bounce)
    vec3 H1 = normalize(lightDir + V);
    float spec1 = pow(max(dot(N, H1), 0.0), 56.0);
    float specArc = smoothstep(0.68, 0.96, dot(N0, normalize(vec3(-0.46, 0.66, 0.59)))) * smoothstep(0.32, 0.85, fresnel);
    vec3 bounceDir = normalize(vec3(0.45, -0.58, 0.68));
    float bounceSpec = pow(max(dot(N, normalize(bounceDir + V)), 0.0), 18.0);

    interior += C_PEARL * (spec1 * 0.75 + specArc * 0.42);
    interior += mix(secondaryLight, C_MINT, 0.5) * bounceSpec * (0.28 + activeEnergy * 0.30);

    // Composite refractive glass sphere smoothly over background layers
    color = mix(color, interior, edgeMask);

    // Crisp outer prismatic bloom right around the glass rim
    float rimLine = exp(-abs(distFromEdge) * 140.0);
    float rimBloom = exp(-abs(distFromEdge) * 28.0) * 0.32;
    color += (diffractionRim * (rimLine * 0.95 + rimBloom) + C_PEARL * rimLine * 0.45) * (0.72 + activeEnergy * 0.45);
  }

  // 5. Front halves of dual 3D orbital energy rings + near floating energy particles (passing IN FRONT of the glass!)
  color += drawOrbitRing(uv, orbRadius * 1.46, 0.98 + sin(t * 0.37) * 0.16, -0.34 + sin(t * 0.29) * 0.14, 0.82 + swirl * 0.55, t, activeEnergy, 1.0, primaryLight, secondaryLight) * (0.95 - uPaused * 0.38);
  color += drawOrbitRing(uv, orbRadius * 1.66, 1.24 + cos(t * 0.31) * 0.18, 0.48 + cos(t * 0.23) * 0.12, -0.62 - swirl * 0.45, t + 1.9, activeEnergy, 1.0, C_ICE, C_IRIS) * (0.62 - uPaused * 0.28);
  color += drawFloatingParticles(uv, t, activeEnergy, uListening, uThinking, uSpeaking, uPaused, 1.0);

  // Filmic soft shoulder tone mapping so highlights stay luminous pearl instead of harsh clipped flat color
  color = color / (1.0 + color * 0.42);
  color = pow(max(color, 0.0), vec3(0.95));

  // Soft circular edge vignette so atmospheric bleed dissolves seamlessly to transparent before canvas borders
  float borderFade = 1.0 - smoothstep(0.76, 1.0, r);
  color *= borderFade;

  float lum = max(color.r, max(color.g, color.b));
  float alpha = clamp(max(edgeMask * 0.985, smoothstep(0.008, 0.48, lum) * 0.96), 0.0, 1.0) * borderFade;

  // Output premultiplied RGBA for WebGL2 transparent canvas compositing
  fragColor = vec4(color * alpha, alpha);
}
`
