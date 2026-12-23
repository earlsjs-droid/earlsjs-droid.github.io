// post.js — DEEPWAKE post-processing pipeline.
//
//   scene (HalfFloat HDR render target, MSAA on MED/HIGH)
//     -> dual-Kawase bloom chain (threshold prefilter, 3-6 levels, additive upsample; 1/4-res start on LOW)
//     -> single full-screen "grade" pass: boost zoom streaks + chromatic fringe, pause blur, bloom add, exposure,
//        tint, PBR-Neutral tone map, sRGB, contrast, saturation, vignette, flash, speed lines, dither + film grain
//
// Uses the vendored EffectComposer / RenderPass / Pass plumbing. The bloom is a custom Pass (not UnrealBloomPass):
// its mip count / start resolution must change per quality tier and the stock pass hard-codes 5 mips x (H+V) blurs.
// If float render targets are unavailable, post.render falls back to a direct renderer.render with ACES tone mapping (no bloom).

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { pickDeviceTier } from './quality.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const finite = (x, d = 0) => (Number.isFinite(x) ? x : d);

// ---------------------------------------------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------------------------------------------
const FS_VERT = /* glsl */`
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}`;

// bloom prefilter: 5-tap dual-Kawase downsample of the scene with soft-knee threshold + Karis-ish firefly weighting
const PREFILTER_FRAG = /* glsl */`
uniform sampler2D tSrc;
uniform vec2  uHalf;        // 0.5 / destination resolution
uniform float uThreshold;
uniform float uKnee;
uniform float uClampMax;
varying vec2 vUv;

vec3 prefilter( vec3 c ) {
	if ( any( isnan( c ) ) || any( isinf( c ) ) ) return vec3( 0.0 );   // one bad pixel would smear into a black square
	c = clamp( c, vec3( 0.0 ), vec3( uClampMax ) );
	float mx = max( max( c.r, c.g ), c.b );
	float lum = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	float br = 0.5 * ( mx + lum );
	float soft = clamp( br - uThreshold + uKnee, 0.0, 2.0 * uKnee );
	soft = soft * soft / ( 4.0 * uKnee + 1e-4 );
	float contrib = max( soft, br - uThreshold ) / max( br, 1e-4 );
	return c * contrib;
}
vec3 tap( vec2 uv ) { return prefilter( texture2D( tSrc, uv ).rgb ); }
float kw( vec3 c ) { return 1.0 / ( 1.0 + dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ); }

void main() {
	vec3 a = tap( vUv );
	vec3 b = tap( vUv + vec2( -uHalf.x, -uHalf.y ) );
	vec3 c = tap( vUv + vec2(  uHalf.x, -uHalf.y ) );
	vec3 d = tap( vUv + vec2( -uHalf.x,  uHalf.y ) );
	vec3 e = tap( vUv + vec2(  uHalf.x,  uHalf.y ) );
	float wa = 4.0 * kw( a ), wb = kw( b ), wc = kw( c ), wd = kw( d ), we = kw( e );
	vec3 sum = a * wa + b * wb + c * wc + d * wd + e * we;
	gl_FragColor = vec4( sum / ( wa + wb + wc + wd + we ), 1.0 );
}`;

const DOWN_FRAG = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uHalf;         // 0.5 / destination resolution
varying vec2 vUv;
void main() {
	vec3 s = texture2D( tSrc, vUv ).rgb * 4.0;
	s += texture2D( tSrc, vUv + vec2( -uHalf.x, -uHalf.y ) ).rgb;
	s += texture2D( tSrc, vUv + vec2(  uHalf.x, -uHalf.y ) ).rgb;
	s += texture2D( tSrc, vUv + vec2( -uHalf.x,  uHalf.y ) ).rgb;
	s += texture2D( tSrc, vUv + vec2(  uHalf.x,  uHalf.y ) ).rgb;
	gl_FragColor = vec4( s * 0.125, 1.0 );
}`;

const UP_FRAG = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uHalf;         // 0.5 / SOURCE (lower-res) resolution
uniform float uScatter;
varying vec2 vUv;
void main() {
	vec3 s = texture2D( tSrc, vUv + vec2( -uHalf.x * 2.0, 0.0 ) ).rgb;
	s += texture2D( tSrc, vUv + vec2( -uHalf.x,  uHalf.y ) ).rgb * 2.0;
	s += texture2D( tSrc, vUv + vec2( 0.0,  uHalf.y * 2.0 ) ).rgb;
	s += texture2D( tSrc, vUv + vec2(  uHalf.x,  uHalf.y ) ).rgb * 2.0;
	s += texture2D( tSrc, vUv + vec2(  uHalf.x * 2.0, 0.0 ) ).rgb;
	s += texture2D( tSrc, vUv + vec2(  uHalf.x, -uHalf.y ) ).rgb * 2.0;
	s += texture2D( tSrc, vUv + vec2( 0.0, -uHalf.y * 2.0 ) ).rgb;
	s += texture2D( tSrc, vUv + vec2( -uHalf.x, -uHalf.y ) ).rgb * 2.0;
	gl_FragColor = vec4( s * ( uScatter / 12.0 ), 0.0 );
}`;

const GRADE_FRAG = /* glsl */`
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform vec2  uRes;          // output size in pixels
uniform float uTime;
uniform float uBloom;
uniform float uExposure;
uniform float uSat;
uniform float uCon;
uniform float uVig;
uniform float uGrain;
uniform float uBoost;
uniform float uChroma;
uniform float uStreak;
uniform float uTaps;
uniform float uPause;
uniform float uBloomNorm;
uniform vec2  uTexel;       // 1 / scene render-target size
uniform float uFxaa;        // 1 = edge-AA the scene (LOW / no MSAA)
uniform float uSharp;       // sharpen amount when rendering below native resolution
uniform vec3  uTint;
uniform vec3  uVigCol;
uniform vec3  uFlash;
varying vec2 vUv;

float hash12( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
float hash11( float p ) { p = fract( p * 0.1031 ); p *= p + 33.33; p *= p + p; return fract( p ); }

// Khronos PBR-Neutral style tone mapper: identity in the shadows/mids (so the authored fog / water hex colours come out
// as authored — ACES' toe crushes deep-water blues), smooth hue-preserving shoulder + gentle desaturation for HDR glows.
vec3 tonemap( vec3 color ) {
	const float startCompression = 0.8 - 0.04;
	const float desaturation = 0.10;   // (0.15 pulled coloured neon highlights to white too early in the dark biomes)
	float x = min( color.r, min( color.g, color.b ) );
	float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
	color -= offset;
	float peak = max( color.r, max( color.g, color.b ) );
	if ( peak < startCompression ) return color;
	float d = 1.0 - startCompression;
	float newPeak = 1.0 - d * d / ( peak + d - startCompression );
	color *= newPeak / peak;
	float g = 1.0 - 1.0 / ( desaturation * ( peak - newPeak ) + 1.0 );
	return mix( color, vec3( newPeak ), g );
}
vec3 toSRGB( vec3 c ) {
	return mix( c * 12.92, 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055, step( vec3( 0.0031308 ), c ) );
}
vec3 scene( vec2 uv ) { return texture2D( tScene, uv ).rgb; }

// FXAA-lite (Lottes-style directional blur along detected edges), edge detection on a compressed luma so HDR glows don't dominate
float edgeLuma( vec3 c ) { float l = dot( c, vec3( 0.299, 0.587, 0.114 ) ); return l / ( 1.0 + l ); }
vec3 fxaaScene( vec2 uv ) {
	vec3 cM = scene( uv );
	vec3 cNW = scene( uv + vec2( -1.0, -1.0 ) * uTexel );
	vec3 cNE = scene( uv + vec2(  1.0, -1.0 ) * uTexel );
	vec3 cSW = scene( uv + vec2( -1.0,  1.0 ) * uTexel );
	vec3 cSE = scene( uv + vec2(  1.0,  1.0 ) * uTexel );
	float lM = edgeLuma( cM ), lNW = edgeLuma( cNW ), lNE = edgeLuma( cNE ), lSW = edgeLuma( cSW ), lSE = edgeLuma( cSE );
	float lMin = min( lM, min( min( lNW, lNE ), min( lSW, lSE ) ) );
	float lMax = max( lM, max( max( lNW, lNE ), max( lSW, lSE ) ) );
	if ( lMax - lMin < max( 0.03, lMax * 0.10 ) ) return cM;
	vec2 dir = vec2( -( ( lNW + lNE ) - ( lSW + lSE ) ), ( ( lNW + lSW ) - ( lNE + lSE ) ) );
	float reduce = max( ( lNW + lNE + lSW + lSE ) * 0.03125, 1.0 / 128.0 );
	float rcpMin = 1.0 / ( min( abs( dir.x ), abs( dir.y ) ) + reduce );
	dir = clamp( dir * rcpMin, vec2( -6.0 ), vec2( 6.0 ) ) * uTexel;
	vec3 rgbA = 0.5 * ( scene( uv + dir * ( 1.0 / 3.0 - 0.5 ) ) + scene( uv + dir * ( 2.0 / 3.0 - 0.5 ) ) );
	vec3 rgbB = rgbA * 0.5 + 0.25 * ( scene( uv + dir * -0.5 ) + scene( uv + dir * 0.5 ) );
	float lB = edgeLuma( rgbB );
	return ( lB < lMin || lB > lMax ) ? rgbA : rgbB;
}

void main() {
	vec2 uv = vUv;
	vec2 cen = uv - 0.5;
	float aspect = uRes.x / uRes.y;
	vec2 ac = vec2( cen.x * aspect, cen.y );
	float r = length( ac );

	vec3 col;
	if ( uBoost > 0.003 ) {
		// radial zoom blur + chromatic fringe, clear in the middle and strongest at the screen edge
		float edge = smoothstep( 0.12, 0.85, r );
		float amt = uBoost * 0.085 * edge;
		vec3 acc = vec3( 0.0 );
		vec3 wsum = vec3( 0.0 );
		float jit = hash12( gl_FragCoord.xy + fract( uTime ) * 37.0 ) - 0.5;   // hides tap stepping
		float cr = uChroma * 10.0;
		for ( int i = 0; i < 6; i ++ ) {
			if ( float( i ) >= uTaps ) break;
			float s = clamp( ( float( i ) + jit ) / ( uTaps - 1.0 ), 0.0, 1.0 );
			vec3 smp = scene( uv - cen * amt * s );
			float base = 1.0 - s * 0.55;
			// chromatic fringe for free: red leans on the far (more zoomed) taps, blue on the near ones
			vec3 w = base * max( vec3( 1.0 + cr * ( 2.0 * s - 1.0 ), 1.0, 1.0 - cr * ( 2.0 * s - 1.0 ) ), 0.05 );
			acc += smp * w;
			wsum += w;
		}
		col = acc / wsum;
	} else {
		col = uFxaa > 0.5 ? fxaaScene( uv ) : scene( uv );
		if ( uSharp > 0.001 ) {
			vec3 nb = scene( uv + vec2( uTexel.x, 0.0 ) ) + scene( uv - vec2( uTexel.x, 0.0 ) ) + scene( uv + vec2( 0.0, uTexel.y ) ) + scene( uv - vec2( 0.0, uTexel.y ) );
			vec3 dl = clamp( col * 4.0 - nb, -col * 0.5, col * 0.5 );
			col += dl * uSharp;
		}
	}

	vec3 bloom = texture2D( tBloom, uv ).rgb;

	vec3 bloomAdd = bloom * uBloom;
	if ( uPause > 0.003 ) {
		// pause: the bloom chain is fed unthresholded (see post.render), so it is a soft, wide blur of the scene
		vec3 soft = bloom * uBloomNorm;
		col = mix( col, soft, 0.9 * uPause );
		bloomAdd *= 1.0 - uPause;
	}

	vec3 hdr = ( col + bloomAdd ) * uExposure * uTint;
	vec3 s = toSRGB( max( tonemap( hdr ), 0.0 ) );

	// contrast about a slightly-below-mid pivot, then saturation (display space)
	s = clamp( ( s - 0.38 ) * uCon + 0.38, 0.0, 1.0 );
	float l = dot( s, vec3( 0.2126, 0.7152, 0.0722 ) );
	s = max( mix( vec3( l ), s, uSat ), 0.0 );

	// vignette: darken + deepen toward the corners
	float v = smoothstep( 0.28, 1.08, r );
	float vig = uVig * v * v * ( 1.4 - 0.4 * v );
	s *= mix( vec3( 1.0 ), uVigCol, clamp( vig * 1.2, 0.0, 1.0 ) );
	s *= 1.0 - 0.55 * vig;

	// pause: desaturate + dim
	l = dot( s, vec3( 0.2126, 0.7152, 0.0722 ) );
	s = mix( s, vec3( l ) * 0.82, 0.6 * uPause );

	// speed lines (boost): short dashes racing outward along random spokes
	if ( uBoost > 0.003 && uStreak > 0.0 ) {
		float a = atan( ac.y, ac.x ) * 0.15915494 + 0.5;
		float n = a * 110.0;
		float id = floor( n );
		float fx = fract( n );
		float h1 = hash11( id ), h2 = hash11( id + 17.3 ), h3 = hash11( id + 41.7 );
		float line = smoothstep( 0.5 * ( 0.10 + 0.22 * h1 ), 0.0, abs( fx - 0.5 ) );
		float along = fract( r * ( 1.2 + h3 ) - uTime * ( 1.4 + h2 * 1.6 ) + h1 * 7.0 );
		float dash = smoothstep( 0.0, 0.08, along ) * smoothstep( 0.5, 0.2, along );
		float on = step( 0.52, h2 );
		float k = line * dash * on * smoothstep( 0.32, 0.9, r ) * uBoost * uStreak;
		s += vec3( 0.55, 0.88, 1.0 ) * k * 0.42;
	}

	s += uFlash * ( 0.4 + 0.6 * smoothstep( 0.1, 0.9, r ) );

	// triangular-PDF dither (kills banding in the deep-water gradients) + faint luminance-weighted grain
	float n1 = hash12( gl_FragCoord.xy + fract( uTime * 0.7 ) * 91.7 );
	float n2 = hash12( gl_FragCoord.yx * 1.31 + fract( uTime * 0.53 ) * 57.3 );
	float lum = dot( s, vec3( 0.2126, 0.7152, 0.0722 ) );
	s += ( n1 + n2 - 1.0 ) * ( 1.0 / 255.0 ) + ( n1 - 0.5 ) * uGrain * ( 0.35 + 1.3 * lum * ( 1.0 - lum ) );

	gl_FragColor = vec4( clamp( s, 0.0, 1.0 ), 1.0 );
}`;

// ---------------------------------------------------------------------------------------------------------------
// Bloom pass (dual Kawase)
// ---------------------------------------------------------------------------------------------------------------
function makeFsMaterial(fragmentShader, uniforms, extra = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: FS_VERT, fragmentShader, uniforms,
    depthTest: false, depthWrite: false, toneMapped: false, ...extra,
  });
}

const RT_OPTS = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false };

class KawaseBloomPass extends Pass {
  constructor(type) {
    super();
    this.needsSwap = false;
    this.type = type;
    this.levelCount = 5;
    this.firstDiv = 2;
    this.threshold = 0.7;
    this.scatter = 0.75;
    this.levels = [];
    this.width = 4; this.height = 4;
    this.fsq = new FullScreenQuad(null);
    this.prefilter = makeFsMaterial(PREFILTER_FRAG, {
      tSrc: { value: null }, uHalf: { value: new THREE.Vector2() }, uThreshold: { value: 0.7 }, uKnee: { value: 0.35 }, uClampMax: { value: 5 },   // 5: stacked additive glows (thrusters, pearl pops, rings) sum to HDR 10-20; unclamped they bloom into screen-sized white discs
    });
    this.down = makeFsMaterial(DOWN_FRAG, { tSrc: { value: null }, uHalf: { value: new THREE.Vector2() } });
    this.up = makeFsMaterial(UP_FRAG, { tSrc: { value: null }, uHalf: { value: new THREE.Vector2() }, uScatter: { value: 0.75 } }, {
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    });
    this._clearCol = new THREE.Color();
  }

  /** (Re)configure level count / start divisor; reallocates targets lazily. */
  configure(levelCount, firstDiv) {
    if (levelCount === this.levelCount && firstDiv === this.firstDiv && this.levels.length) return;
    this.levelCount = levelCount; this.firstDiv = firstDiv;
    this._rebuild();
  }

  setSize(width, height) {
    this.width = Math.max(2, Math.floor(width)); this.height = Math.max(2, Math.floor(height));
    this._rebuild();
  }

  _rebuild() {
    let w = Math.max(2, Math.ceil(this.width / this.firstDiv));
    let h = Math.max(2, Math.ceil(this.height / this.firstDiv));
    const n = this.levelCount;
    for (let i = 0; i < n; i++) {
      let rt = this.levels[i];
      if (!rt) { rt = new THREE.WebGLRenderTarget(w, h, { ...RT_OPTS, type: this.type }); rt.texture.name = 'DW.bloom' + i; this.levels[i] = rt; }
      else if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
      w = Math.max(2, Math.floor(w / 2)); h = Math.max(2, Math.floor(h / 2));
    }
    while (this.levels.length > n) this.levels.pop().dispose();
  }

  get texture() { return this.levels[0].texture; }

  render(renderer, writeBuffer, readBuffer) {
    const L = this.levels, n = L.length;
    if (!n) return;
    const oldAuto = renderer.autoClear;
    const oldAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this._clearCol);
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);

    // 1. prefilter scene -> level 0
    const pf = this.prefilter;
    pf.uniforms.tSrc.value = readBuffer.texture;
    pf.uniforms.uHalf.value.set(0.5 / L[0].width, 0.5 / L[0].height);
    pf.uniforms.uThreshold.value = this.threshold;
    pf.uniforms.uKnee.value = Math.max(this.threshold * 0.5, 0.05);
    this.fsq.material = pf;
    renderer.setRenderTarget(L[0]);
    renderer.clear(true, false, false);
    this.fsq.render(renderer);

    // 2. downsample chain
    this.fsq.material = this.down;
    for (let i = 1; i < n; i++) {
      this.down.uniforms.tSrc.value = L[i - 1].texture;
      this.down.uniforms.uHalf.value.set(0.5 / L[i].width, 0.5 / L[i].height);
      renderer.setRenderTarget(L[i]);
      renderer.clear(true, false, false);
      this.fsq.render(renderer);
    }

    // 3. additive upsample: level[i] += scatter * tent(level[i+1])
    this.fsq.material = this.up;
    this.up.uniforms.uScatter.value = this.scatter;
    for (let i = n - 2; i >= 0; i--) {
      this.up.uniforms.tSrc.value = L[i + 1].texture;
      this.up.uniforms.uHalf.value.set(0.5 / L[i + 1].width, 0.5 / L[i + 1].height);
      renderer.setRenderTarget(L[i]);
      this.fsq.render(renderer);
    }

    renderer.autoClear = oldAuto;
    renderer.setClearColor(this._clearCol, oldAlpha);
  }

  dispose() {
    for (const rt of this.levels) rt.dispose();
    this.levels.length = 0;
    this.prefilter.dispose(); this.down.dispose(); this.up.dispose();
    this.fsq.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Grade pass
// ---------------------------------------------------------------------------------------------------------------
class GradePass extends Pass {
  constructor() {
    super();
    this.needsSwap = false;
    this.bloomPass = null;
    this.blackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.blackTex.needsUpdate = true;
    this.uniforms = {
      tScene: { value: null }, tBloom: { value: this.blackTex },
      uRes: { value: new THREE.Vector2(960, 540) }, uTime: { value: 0 },
      uBloom: { value: 0.8 }, uExposure: { value: 1 }, uSat: { value: 1.1 }, uCon: { value: 1.05 }, uVig: { value: 0.35 },
      uGrain: { value: 0.012 }, uBoost: { value: 0 }, uChroma: { value: 0 }, uStreak: { value: 1 }, uTaps: { value: 6 },
      uPause: { value: 0 }, uBloomNorm: { value: 0.3 }, uTexel: { value: new THREE.Vector2(1 / 960, 1 / 540) }, uFxaa: { value: 0 }, uSharp: { value: 0 }, uTint: { value: new THREE.Color(1, 1, 1) }, uVigCol: { value: new THREE.Color(0.62, 0.8, 1) },
      uFlash: { value: new THREE.Color(0, 0, 0) },
    };
    this.material = makeFsMaterial(GRADE_FRAG, this.uniforms);
    this.fsq = new FullScreenQuad(this.material);
  }
  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tScene.value = readBuffer.texture;
    this.uniforms.tBloom.value = (this.bloomPass && this.bloomPass.enabled && this.bloomPass.levels.length) ? this.bloomPass.texture : this.blackTex;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsq.render(renderer);
  }
  dispose() { this.material.dispose(); this.fsq.dispose(); this.blackTex.dispose(); }
}

// ---------------------------------------------------------------------------------------------------------------
// createPost
// ---------------------------------------------------------------------------------------------------------------
const QUALITY_CFG = [
  { samples: 0, levels: 4, firstDiv: 4, taps: 4, grain: 0.0 },   // LOW
  { samples: 2, levels: 5, firstDiv: 2, taps: 5, grain: 0.010 },   // MED
  { samples: 4, levels: 6, firstDiv: 2, taps: 6, grain: 0.012 },   // HIGH
];

// MSAA on an RGBA16F target is the single most expensive part of MED (SwiftShader: scene pass -44 % without it) and costs a phone twice the
// colour/depth bandwidth plus a resolve; phones therefore use the FXAA-lite path of the grade pass below HIGH. HIGH (never reached on phones) keeps MSAA.
const PHONE_NO_MSAA = (() => { try { return !!pickDeviceTier().phone; } catch (e) { return false; } })();

export function createPost({ THREE: _T, renderer, scene, camera, biome, quality = 2, settings = {} } = {}) {
  const ext = renderer.extensions;
  const floatOK = !!(renderer.capabilities.isWebGL2 !== false && (ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float')));
  const maxSamples = ext.has('EXT_color_buffer_float') ? (renderer.capabilities.maxSamples || 0) : 0;   // MSAA on half-float needs EXT_color_buffer_float

  const post = {
    mode: floatOK ? 'full' : 'direct',
    stats: { calls: 0, triangles: 0 },       // scene-only draw stats of the last frame (post passes excluded)
    renderScale: 1,
    quality: 2,
  };

  let qi = quality === 0 || quality === 1 || quality === 2 ? quality : 2;
  let cssW = 0, cssH = 0, pixelRatio = 1;
  let boostTarget = 0, boostCur = 0, pausedTarget = 0, pauseCur = 0;
  let flashColor = new THREE.Color(1, 1, 1), flashLevel = 0, flashDecay = 8, flashAttack = 0, flashPeak = 0, lastFlashT = -10;
  let clockT = 0, lastWall = (typeof performance !== 'undefined' ? performance.now() : 0);
  let disposed = false;
  let curBiome = biome || null;
  const g = { bloom: { strength: 0.8, radius: 0.6, threshold: 0.7 }, sat: 1.1, con: 1.05, vig: 0.35 };
  const tintColor = new THREE.Color(1, 1, 1);

  let composer = null, renderPass = null, bloomPass = null, gradePass = null;

  if (floatOK) {
    const rt = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: true, stencilBuffer: false, samples: 0,
    });
    rt.texture.name = 'DW.scene';
    composer = new EffectComposer(renderer, rt);
    renderPass = new RenderPass(scene, camera);
    bloomPass = new KawaseBloomPass(THREE.HalfFloatType);
    gradePass = new GradePass();
    gradePass.bloomPass = bloomPass;
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(gradePass);
  }

  function applyBiome() {
    const b = curBiome || {};
    const bl = b.bloom || {};
    g.bloom.strength = finite(bl.strength, 0.8);
    g.bloom.radius = clamp(finite(bl.radius, 0.6), 0, 1);
    g.bloom.threshold = Math.max(finite(bl.threshold, 0.7), 0);
    const gr = b.grade || {};
    g.sat = finite(gr.saturation, 1.1);
    g.con = finite(gr.contrast, 1.05);
    g.vig = clamp(finite(gr.vignette, 0.35), 0, 1);
    tintColor.set(gr.tint || '#ffffff');
    if (bloomPass) {
      bloomPass.threshold = g.bloom.threshold;
      bloomPass.scatter = 0.52 + 0.4 * g.bloom.radius;
    }
    if (gradePass) {
      const u = gradePass.uniforms;
      u.uSat.value = g.sat; u.uCon.value = g.con; u.uVig.value = g.vig;
      u.uTint.value.copy(tintColor);
      // vignette colour: deep water tint of the biome's far colour, brightened a little so it never goes dead black
      const far = new THREE.Color((b.water && b.water.far) || '#04263a');
      u.uVigCol.value.setRGB(0.5 + far.r * 1.2, 0.68 + far.g * 0.9, 0.9 + far.b * 0.4);
      u.uVigCol.value.r = Math.min(u.uVigCol.value.r, 1); u.uVigCol.value.g = Math.min(u.uVigCol.value.g, 1); u.uVigCol.value.b = Math.min(u.uVigCol.value.b, 1);
    }
  }

  function applyQuality() {
    const c = QUALITY_CFG[qi];
    post.quality = qi;
    if (!composer) return;
    const samples = Math.min(PHONE_NO_MSAA && qi < 2 ? 0 : c.samples, maxSamples);
    for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
      if (rt.samples !== samples) { rt.samples = samples; rt.dispose(); }
    }
    bloomPass.configure(c.levels, c.firstDiv);
    gradePass.uniforms.uTaps.value = c.taps;
    gradePass.uniforms.uFxaa.value = samples === 0 ? 1 : 0;
  }

  function applySize() {
    if (cssW <= 0 || cssH <= 0) return;
    // keep the renderer's drawing buffer in sync (integrator may also do it; this is idempotent)
    const canvas = renderer.domElement;
    const cur = renderer.getSize(_v2);
    if (renderer.getPixelRatio() !== pixelRatio || cur.x !== cssW || cur.y !== cssH) {
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(cssW, cssH, !!(canvas && canvas.style && canvas.style.width));
    }
    if (!composer) return;
    composer.setPixelRatio(pixelRatio * post.renderScale);
    composer.setSize(cssW, cssH);
    gradePass.uniforms.uRes.value.set(Math.max(1, Math.round(cssW * pixelRatio)), Math.max(1, Math.round(cssH * pixelRatio)));
    gradePass.uniforms.uTexel.value.set(1 / composer.renderTarget2.width, 1 / composer.renderTarget2.height);
    gradePass.uniforms.uSharp.value = post.renderScale < 0.98 ? (1 - post.renderScale) * 0.9 : 0;
  }
  const _v2 = new THREE.Vector2();

  applyBiome();
  applyQuality();
  {
    const s = renderer.getSize(_v2);
    cssW = s.x || 960; cssH = s.y || 540; pixelRatio = renderer.getPixelRatio() || 1;
    applySize();
  }

  function wallDelta() {
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const d = clamp((now - lastWall) / 1000, 0, 0.1);
    lastWall = now;
    return d;
  }

  // ------------------------------------------------------------------------------------------------ public API
  post.render = function render(dt, frame) {
    if (disposed) return;
    const wall = wallDelta();
    const d = clamp(finite(dt) > 1e-5 ? dt : wall, 0, 0.1);
    clockT += d;
    const reduce = !!(settings && settings.reduceMotion);

    // smoothing (boost rises fast, falls a bit slower; pause fades over ~0.25 s)
    boostCur += (boostTarget - boostCur) * (1 - Math.exp(-d * (boostTarget > boostCur ? 9 : 4.5)));
    pauseCur += (pausedTarget - pauseCur) * (1 - Math.exp(-(d > 1e-4 ? d : wall) * 9));
    if (Math.abs(boostCur - boostTarget) < 1e-3) boostCur = boostTarget;
    if (Math.abs(pauseCur - pausedTarget) < 1e-3) pauseCur = pausedTarget;

    // flash envelope: quick attack, exponential decay
    if (flashAttack > 0) {
      flashAttack -= d;
      flashLevel += (flashPeak - flashLevel) * (1 - Math.exp(-d * 60));
    } else {
      flashLevel *= Math.exp(-d * flashDecay);
      if (flashLevel < 0.002) flashLevel = 0;
    }

    if (post.mode === 'direct') {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      renderer.render(scene, camera);
      return;
    }

    const u = gradePass.uniforms;
    const boost = boostCur;
    u.uTime.value = reduce ? 0.0 : (frame && Number.isFinite(frame.time) ? frame.time : clockT);
    u.uBoost.value = boost * (reduce ? 0.35 : 1);
    u.uChroma.value = (reduce ? 0.0 : 0.075) * boost;
    u.uStreak.value = reduce ? 0 : 1;
    u.uPause.value = pauseCur;
    bloomPass.threshold = g.bloom.threshold * (1 - pauseCur);
    { // energy normaliser for the pause blur: sum of the additive upsample weights
      let sum = 0, w = 1; for (let i = 0; i < bloomPass.levels.length; i++) { sum += w; w *= bloomPass.scatter; }
      u.uBloomNorm.value = 1 / Math.max(sum, 1e-3);
    }
    u.uGrain.value = reduce ? 0 : QUALITY_CFG[qi].grain;
    u.uBloom.value = g.bloom.strength * (1 + 0.4 * boost * (reduce ? 0.3 : 1));
    u.uFlash.value.setRGB(flashColor.r * flashLevel, flashColor.g * flashLevel, flashColor.b * flashLevel);

    composer.render(d);
  };

  // capture scene-pass stats right after the RenderPass (before the post quads add to the counters)
  if (renderPass) {
    const origRender = renderPass.render.bind(renderPass);
    renderPass.render = function (r, wb, rb, dt, mask) {
      const info = r.info;
      const c0 = info.render.calls, t0 = info.render.triangles;
      origRender(r, wb, rb, dt, mask);
      const reset = info.autoReset;
      post.stats.calls = reset ? info.render.calls : info.render.calls - c0;
      post.stats.triangles = reset ? info.render.triangles : info.render.triangles - t0;
    };
  }

  post.setSize = function setSize(width, height, pr) {
    // ignore degenerate sizes (hidden / minimised canvas reports 0): keep the previous buffers
    const w = Math.floor(finite(width, 0)), h = Math.floor(finite(height, 0));
    if (w < 1 || h < 1) return;
    cssW = w; cssH = h;
    pixelRatio = clamp(finite(pr, pixelRatio || 1), 0.25, 4);
    applySize();
  };

  post.setQuality = function setQuality(q) {
    const n = q === 0 || q === 1 || q === 2 ? q : 2;
    if (n === qi && composer) { post.quality = qi; return; }
    qi = n;
    applyQuality();
    applySize();
  };

  post.setRenderScale = function setRenderScale(scale) {
    const s = clamp(Math.round(finite(scale, 1) * 20) / 20, 0.5, 1);   // 5 % steps: avoids RT churn
    if (s === post.renderScale) return;
    post.renderScale = s;
    applySize();
  };

  post.setBoost = function setBoost(amount) { boostTarget = clamp(finite(amount), 0, 1); };

  /** Brief additive overlay. Rate-limited to <= 3 Hz (flashes arriving sooner than 0.34 s after the last are ignored). */
  post.flash = function flash(color, amount = 0.35, duration = 0.25) {
    const reduce = !!(settings && settings.reduceMotion);
    if (clockT - lastFlashT < 0.34) return;
    lastFlashT = clockT;
    const a = clamp(finite(amount, 0.35), 0, 0.7) * (reduce ? 0.4 : 1);
    flashColor.set(color !== undefined && color !== null ? color : '#ffffff');
    flashPeak = a;
    flashAttack = 0.045;
    flashDecay = 4.0 / clamp(finite(duration, 0.25), 0.08, 1.5);
  };

  post.setPaused = function setPaused(on) { pausedTarget = on ? 1 : 0; };

  /** Switch biome grade/bloom without recreating the pipeline. */
  post.setBiome = function setBiome(b) { curBiome = b; applyBiome(); };
  post.setCamera = function setCamera(cam) { if (renderPass) renderPass.camera = cam; camera = cam; };
  post.getComposer = () => composer;

  post.dispose = function dispose() {
    if (disposed) return;
    disposed = true;
    if (composer) {
      renderPass.dispose && renderPass.dispose();
      bloomPass.dispose();
      gradePass.dispose();
      composer.dispose();
    }
  };

  return post;
}
