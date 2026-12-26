/**
 * Northern lights: four ribbons that wave along the top of the window, and light that rises from them in folds. The
 * light runs from green over blue and violet to pink and back, and starts at the left with the theme's glow, so what
 * glows in the window has the color of the light above it. It goes out over the chat, and never gets so bright that
 * words over it are hard to read.
 */
const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, powerPreference: 'low-power' })
if (!gl) throw Error('This Mac gave it no WebGL 2.')

const GREEN = 2.62
const PINK = 5.74
/** How far the lights reach, in points from the left. */
const REACH = 880

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 frame;  // width and height in points, pixels in a point, time
uniform float hue;
uniform vec3 background;
out vec4 color;

const float TURN = 0.0097564383, TAU = 6.2831853, MOST = 0.039;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

vec2 lean(vec2 i, float t) {
  float h = hash(i), turns = 40.0 + floor(fract(h * 31.7) * 41.0);
  float a = TAU * h + t * TURN * (fract(h * 7.7) > 0.5 ? turns : -turns);
  return vec2(cos(a), sin(a));
}

// Noise whose slopes turn in place, so it boils slowly and never slides.
float flow(vec2 p, float t) {
  vec2 i = floor(p), f = p - i, u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(dot(lean(i, t), f), dot(lean(i + vec2(1, 0), t), f - vec2(1, 0)), u.x),
             mix(dot(lean(i + vec2(0, 1), t), f - vec2(0, 1)), dot(lean(i + 1.0, t), f - 1.0), u.x), u.y);
}

vec3 toLight(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045)))); }
vec3 toScreen(vec3 c) { return mix(1.055 * pow(max(c, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308)))); }
vec3 add(vec3 a, vec3 b) { return 1.0 - (1.0 - a) * exp(-b); }

// All equally bright, from OKLab: green over blue and violet to pink, and back again.
vec3 wander(float at) {
  float h = mix(${GREEN.toFixed(2)}, ${PINK.toFixed(2)}, 0.5 - 0.5 * cos(at)), a = 0.17 * cos(h), b = 0.17 * sin(h);
  vec3 k = vec3(0.73 + 0.3963377774 * a + 0.2158037573 * b, 0.73 - 0.1055613458 * a - 0.0638541728 * b, 0.73 - 0.0894841775 * a - 1.2914855480 * b);
  k = k * k * k;
  return max(vec3(4.0767416621 * k.x - 3.3077115913 * k.y + 0.2309699292 * k.z,
                  -1.2684380046 * k.x + 2.6097574011 * k.y - 0.3413193965 * k.z,
                  -0.0041960863 * k.x - 0.7034186147 * k.y + 1.7076147010 * k.z), 0.0);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, frame.y * frame.z - gl_FragCoord.y) / frame.z;
  float t = frame.w, w = t * TURN, x = p.x * 1.15, high = 0.56, tall = 0.72, curtain = 0.0;
  vec3 colors = vec3(0), wires = vec3(0);
  for (int i = 0; i < 4; i++) {
    float n = float(i), seed = 0.7 + n * 1.9;
    float slide = x * 0.0043 + w * 43.0 + seed * 1.3, q = x + 46.0 * sin(slide), dq = 1.0 + 0.198 * cos(slide);
    float a = q * 0.0105 - w * (83.0 + 2.0 * n) + seed * 0.35, b = q * 0.0190 + w * (67.0 - 3.0 * n) + seed * 0.8, c = q * 0.0350 - w * (131.0 + 6.0 * n) + seed * 1.4;
    float big = 36.0 * (0.8 + 0.2 * sin(w * 37.0 + seed * 2.0)), mid = 13.0 * (0.7 + 0.3 * sin(w * 53.0 + seed * 3.1));
    float y = big * sin(a) + mid * sin(b) + 4.5 * sin(c), fold = 0.5 + 0.5 * sin(a + 2.4);
    float steep = dq * (big * 0.0105 * cos(a) + mid * 0.0190 * cos(b) + 4.5 * 0.0350 * cos(c)) * high * 1.15;
    float up = (62.0 + (n - 1.5) * 10.0 + y * high - p.y) / sqrt(1.0 + steep * steep);
    if (up < -30.0 || up > 420.0 * tall) continue;
    float above = max(up, 0.0) / tall, under = max(-up, 0.0);
    float along = 0.34 + 0.66 * smoothstep(-0.34, 0.42, flow(vec2(x / 210.0 + seed * 7.3, seed * 3.1), t));
    float runs = 0.74 + 0.36 * sin(x * 0.0088 - w * (103.0 + 4.0 * n) + 1.6 * sin(x * 0.0037 + w * 41.0 + seed) + seed * 2.7);
    float lit = along * runs, r = x + y * 0.4;
    float ray = sin(r * 0.115 - w * 97.0 + 2.2 * sin(r * 0.031 + w * 71.0 + seed) + seed * 5.0) * sin(r * 0.047 + w * 139.0 + seed * 2.0);
    float veil = lit * (0.055 * exp(-above / 9.0) + 0.062 * (0.40 + fold) * (1.0 + 0.42 * ray * clamp(above / 14.0, 0.0, 1.0)) * exp(-above / (32.0 + 44.0 * fold)));
    veil *= exp(-under / 5.0);
    vec3 tint = wander(hue + n * 0.85 + p.x / 430.0 * 1.7 + above / 120.0);
    colors += tint * veil * veil;
    curtain += veil * veil;
    wires += tint * exp(-abs(up) / 0.62) * lit;
  }
  float reach = 1.0 - smoothstep(${(REACH * 0.55).toFixed(1)}, ${REACH.toFixed(1)}, p.x);
  vec3 dark = toLight(background), veiled = (curtain > 1e-9 ? colors / curtain : vec3(0)) * sqrt(curtain);
  vec3 light = add(add(dark, veiled * reach), wires * 1.2 * reach);
  light = mix(dark, light, 1.0 - smoothstep(frame.y * 0.8, frame.y, p.y));
  float bright = dot(light, vec3(0.2126, 0.7152, 0.0722));
  if (bright > MOST * 0.6) light *= MOST * (0.6 + 0.4 * (1.0 - exp((MOST * 0.6 - bright) / (MOST * 0.4)))) / bright;
  // What this adds to the background, as see-through as can be, so whatever is behind the window still shows.
  vec3 shown = toScreen(light), over = max((shown - background) / (1.0 - background), 0.0);
  float solid = max(over.r, max(over.g, over.b));
  color = vec4(max(shown - (1.0 - solid) * background, 0.0), solid);
}`

const program = gl.createProgram()
for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
  const shader = gl.createShader(kind)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader))
  gl.attachShader(program, shader)
}
gl.linkProgram(program)
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
gl.useProgram(program)
const frame = gl.getUniformLocation(program, 'frame')
const hue = gl.getUniformLocation(program, 'hue')
const background = gl.getUniformLocation(program, 'background')

/** Where on the way from green to pink a color is, as `wander` counts it: 0 for green, pi for pink. */
function onTheWay(rgb) {
  const [r, g, b] = rgb.map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const turn = Math.atan2(0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s)
  const share = ((turn < 0 ? turn + 2 * Math.PI : turn) - GREEN) / (PINK - GREEN)
  return Math.acos(1 - 2 * Math.min(1, Math.max(0, share)))
}

return ({ time, width, height, sharpness, colors }) => {
  gl.viewport(0, 0, canvas.width, canvas.height)
  // Every wave fits a whole number of times into these 644 seconds, so the picture never jumps.
  gl.uniform4f(frame, width, height, sharpness, (time * 0.5 + 40) % 644.004)
  gl.uniform1f(hue, onTheWay(colors.glow))
  gl.uniform3fv(background, colors.background)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}
