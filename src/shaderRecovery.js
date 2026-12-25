/**
 * Keeps the globe drawing when a phone's GPU driver rejects a shader.
 *
 * Cesium stops its render loop for good when one fragment shader fails to
 * compile, and some Android drivers reject one with an empty log. This wraps
 * `linkProgram`: a program whose fragment shader failed is built again from
 * the same source, then from a small stand-in, so one effect is lost instead
 * of the whole globe. Loads before `main.js`. A lost context is left alone.
 */

const failures = [];

function gpuName(gl) {
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(
      gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    );
  } catch {
    return 'desconocida';
  }
}

const hasDefine = (source, name) =>
  new RegExp(`^\\s*#define\\s+${name}\\b`, 'm').test(source);
const hasInput = (source, declaration) =>
  new RegExp(`^\\s*in\\s+${declaration}\\s*;`, 'm').test(source);

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
layout(location = 0) out vec4 out_FragColor;
`;

/** The globe's surface: its imagery blended, without lighting or haze. */
function globeSurface(source) {
  const units = Number(
    source.match(/^\s*#define\s+TEXTURE_UNITS\s+(\d+)/m)?.[1] ?? 0,
  );
  const logDepth =
    hasDefine(source, 'LOG_DEPTH') && !hasDefine(source, 'DISABLE_LOG_DEPTH');
  const layers = Array.from(
    { length: units },
    (_, i) => `
  uv = u_dayTextureUseWebMercatorT[${i}] ? v_textureCoordinates.xz : v_textureCoordinates.xy;
  box = u_dayTextureTexCoordsRectangle[${i}];
  place = u_dayTextureTranslationAndScale[${i}];
  inside = step(box.xy, uv) * step(uv, box.zw);
  texel = texture(u_dayTextures[${i}], uv * place.zw + place.xy);
  color = mix(color, texel.rgb, texel.a * inside.x * inside.y);`,
  ).join('');
  return `${HEADER}
uniform vec4 u_initialColor;
in vec3 v_textureCoordinates;
${
  units
    ? `uniform sampler2D u_dayTextures[${units}];
uniform vec4 u_dayTextureTranslationAndScale[${units}];
uniform bool u_dayTextureUseWebMercatorT[${units}];
uniform vec4 u_dayTextureTexCoordsRectangle[${units}];`
    : ''
}
${
  logDepth
    ? `in float v_depthFromNearPlusOne;
uniform float czm_oneOverLog2FarDepthFromNearPlusOne;`
    : ''
}
void main() {
  vec3 color = u_initialColor.rgb;
  vec2 uv; vec4 box; vec4 place; vec2 inside; vec4 texel;${layers}
  out_FragColor = vec4(color, 1.0);
  ${logDepth ? 'gl_FragDepth = log2(max(v_depthFromNearPlusOne, 1e-6)) * czm_oneOverLog2FarDepthFromNearPlusOne;' : ''}
}`;
}

/** A small fragment shader to stand in for `source`. */
export function standInFor(source) {
  if (/\bu_initialColor\b/.test(source)) {
    return { kind: 'superficie del globo', source: globeSurface(source) };
  }
  // A full-screen step passes its input on, or the picture would go black.
  const input = ['colorTexture', 'u_opaque', 'u_texture'].find((name) =>
    new RegExp(`uniform\\s+(?:\\w+\\s+)?sampler2D\\s+${name}\\s*;`).test(
      source,
    ),
  );
  if (input && hasInput(source, 'vec2\\s+v_textureCoordinates')) {
    return {
      kind: 'efecto de pantalla',
      source: `${HEADER}
uniform sampler2D ${input};
in vec2 v_textureCoordinates;
void main() { out_FragColor = texture(${input}, v_textureCoordinates); }`,
    };
  }
  return {
    kind: 'efecto',
    source: `${HEADER}
void main() { out_FragColor = vec4(0.0); discard; }`,
  };
}

/** Names that tell which shader failed. */
function uniformNames(source) {
  const names = [...source.matchAll(/^\s*uniform\s+[^;]*?(\w+)(?:\[\w+\])?;/gm)]
    .map((match) => match[1])
    .filter((name) => !name.startsWith('czm_'));
  return [...new Set(names)].slice(0, 6).join(', ') || 'sin nombre';
}

let refresh = null;
function showNotice() {
  if (refresh) {
    refresh();
    return;
  }
  const box = document.createElement('details');
  box.id = 'gev-shader-recovery';
  box.translate = false;
  box.style.cssText =
    'position:fixed;left:8px;top:84px;z-index:99999;max-width:min(320px,80vw);' +
    'max-height:50vh;overflow:auto;padding:6px 10px;border-radius:8px;' +
    'background:#0a0a0fe6;border:1px solid #00d4ff66;color:#cfefff;' +
    'font:12px/1.5 system-ui,sans-serif;white-space:pre-wrap;' +
    'user-select:text;overflow-wrap:anywhere';
  const summary = document.createElement('summary');
  const body = document.createElement('div');
  box.append(summary, body);
  refresh = () => {
    summary.textContent = `Modo compatible (${failures.length})`;
    body.textContent = [
      `GPU: ${failures[0].gpu}`,
      ...failures.map(
        (f, i) =>
          `${i + 1}. ${f.kind}: ${f.result}\n   ${f.uniforms}\n   ${f.log}`,
      ),
    ].join('\n');
  };
  refresh();
  const attach = () => document.body.append(box);
  if (document.body) attach();
  else addEventListener('DOMContentLoaded', attach, { once: true });
}

/** Wrap `linkProgram` on a WebGL context prototype. */
export function installShaderRecovery(prototype, { notify = showNotice } = {}) {
  if (!prototype || prototype.gevShaderRecovery) return;
  prototype.gevShaderRecovery = true;
  const link = prototype.linkProgram;
  prototype.linkProgram = function linkProgram(program) {
    link.call(this, program);
    if (this.getProgramParameter(program, this.LINK_STATUS)) return;
    if (this.isContextLost()) return;
    const shaders = this.getAttachedShaders(program) ?? [];
    const fragment = shaders.find(
      (s) =>
        this.getShaderParameter(s, this.SHADER_TYPE) === this.FRAGMENT_SHADER,
    );
    const vertex = shaders.find((s) => s !== fragment);
    if (!fragment || !vertex) return;
    if (!this.getShaderParameter(vertex, this.COMPILE_STATUS)) return;
    const original = this.getShaderSource(fragment) ?? '';
    // The app's own feature probes expect to see their failures.
    if (!original.includes('czm_') && !original.includes('out_FragColor'))
      return;
    const log =
      this.getShaderInfoLog(fragment) ||
      this.getProgramInfoLog(program) ||
      '(sin detalle)';
    const attempt = (source) => {
      this.shaderSource(fragment, source);
      this.compileShader(fragment);
      link.call(this, program);
      return this.getProgramParameter(program, this.LINK_STATUS);
    };
    const standIn = standInFor(original);
    let result = 'recuperado al reintentar';
    if (!attempt(original)) {
      result = attempt(standIn.source)
        ? 'versión sencilla'
        : `falló también: ${this.getShaderInfoLog(fragment) || this.getProgramInfoLog(program) || '(sin detalle)'}`;
    }
    const failure = {
      gpu: gpuName(this),
      kind: standIn.kind,
      uniforms: uniformNames(original),
      log: String(log).slice(0, 300),
      result,
    };
    failures.push(failure);
    console.warn('[Render] Shader replaced:', failure);
    notify(failure);
  };
}

if (typeof WebGL2RenderingContext !== 'undefined')
  installShaderRecovery(WebGL2RenderingContext.prototype);
