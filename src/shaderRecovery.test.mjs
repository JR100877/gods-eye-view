import assert from 'node:assert/strict';
import test from 'node:test';

import { installShaderRecovery, standInFor } from './shaderRecovery.js';

/** A context whose fragment shaders compile only when `accepts(source)`. */
function fakeContext(accepts, { lost = false } = {}) {
  const vertex = { type: 1, source: 'v' };
  const fragment = { type: 2, source: '' };
  class Context {
    SHADER_TYPE = 'type';
    COMPILE_STATUS = 'ok';
    LINK_STATUS = 'link';
    FRAGMENT_SHADER = 2;
    linkProgram(program) {
      program.linked = accepts(fragment.source);
    }
    getProgramParameter(program) {
      return program.linked;
    }
    getShaderParameter(shader, name) {
      return name === 'type' ? shader.type : shader === vertex;
    }
    getAttachedShaders() {
      return [vertex, fragment];
    }
    getShaderSource(shader) {
      return shader.source;
    }
    shaderSource(shader, source) {
      shader.source = source;
    }
    compileShader() {}
    getShaderInfoLog() {
      return '';
    }
    getProgramInfoLog() {
      return '';
    }
    getExtension() {
      return null;
    }
    getParameter() {
      return 'Test GPU';
    }
    isContextLost() {
      return lost;
    }
  }
  const seen = [];
  installShaderRecovery(Context.prototype, { notify: (f) => seen.push(f) });
  return { gl: new Context(), fragment, seen };
}

const EFFECT = 'uniform float u_glow;\nout vec4 out_FragColor;\n';

test('a rejected shader is replaced and reported; the program links', (t) => {
  t.mock.method(console, 'warn', () => {});
  const { gl, fragment, seen } = fakeContext((s) => s.includes('discard'));
  fragment.source = EFFECT;
  const program = {};
  gl.linkProgram(program);
  assert.equal(program.linked, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].gpu, 'Test GPU');
  assert.equal(seen[0].uniforms, 'u_glow');
});

test('a good shader and a lost context are left alone', () => {
  const good = fakeContext(() => true);
  good.fragment.source = EFFECT;
  good.gl.linkProgram({});
  assert.equal(good.seen.length, 0);

  const lost = fakeContext(() => false, { lost: true });
  lost.fragment.source = EFFECT;
  lost.gl.linkProgram({});
  assert.equal(lost.seen.length, 0);
  assert.equal(lost.fragment.source, EFFECT);
});

test('stand-ins keep the globe imagery and pass full-screen steps on', () => {
  const globe = standInFor(
    '#define TEXTURE_UNITS 2\n#define LOG_DEPTH\nuniform vec4 u_initialColor;',
  );
  assert.match(globe.source, /u_dayTextures\[1\]/);
  assert.match(globe.source, /gl_FragDepth/);
  const pass = standInFor(
    'uniform sampler2D colorTexture;\nin vec2 v_textureCoordinates;\n',
  );
  assert.match(pass.source, /texture\(colorTexture/);
});
