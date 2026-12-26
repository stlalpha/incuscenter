import React, { useEffect, useRef, useState } from 'react';
import embersPhoto from '../assets/mcbros-bg-embers.jpg';

interface McBrosEmberCanvasProps {
  /** Optional ref to the centered auth card so the Chebyshev keep-out guard tracks its exact bounds. */
  cardRef?: React.RefObject<HTMLDivElement | null>;
}

const VS =
  'attribute vec2 aPos;varying vec2 vUv;' +
  'void main(){vUv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}';

const FS = [
  'precision mediump float;',
  'uniform sampler2D uTex;uniform vec2 uRes;uniform vec2 uTexRes;',
  'uniform float uTime;uniform float uAmp;varying vec2 vUv;',
  'float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453123);}',
  'float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.0-2.0*f);',
  ' return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),u.x),',
  '            mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),u.x),u.y);}',
  'float fbm(vec2 p){float v=0.0;float a=0.5;',
  ' for(int k=0;k<4;k++){v+=a*vnoise(p);p*=2.03;a*=0.5;}return v;}',
  'void main(){',
  ' float ra=uRes.x/uRes.y;float ta=uTexRes.x/uTexRes.y;',
  ' vec2 s=(ra>ta)?vec2(1.0,ta/ra):vec2(ra/ta,1.0);',
  ' float narrow=smoothstep(1.6,0.8,ra);',
  ' vec2 ctr=vec2(0.5+(1.0-s.x)*0.5*narrow,0.5);',
  ' vec2 np=vec2(vUv.x*6.5,vUv.y*4.2-uTime*0.30);',
  ' float n1=fbm(np);',
  ' float n2=fbm(np+vec2(5.2,1.3)+uTime*0.05);',
  ' vec2 disp=vec2(n1-0.5,n2-0.5);',
  ' float mask=smoothstep(1.0,0.12,vUv.y);',
  ' float amp=uAmp*mask;',
  ' vec2 uv=(vUv-0.5)*s+ctr+disp*amp;',
  ' uv=clamp(uv,0.001,0.999);',
  ' vec4 col=texture2D(uTex,uv);',
  ' col.rgb+=vec3(0.055,0.020,0.0)*mask*(n1-0.5);',
  ' gl_FragColor=vec4(col.rgb,1.0);}',
].join('\n');

const EVS = [
  'precision highp float;',
  'attribute vec2 aQuad;',
  'attribute vec4 aSeedA;',
  'attribute vec4 aSeedB;',
  'attribute vec4 aSeedC;',
  'uniform float uT;',
  'uniform vec2  uRes;',
  'uniform float uDpr;',
  'uniform vec4  uGuard;',
  'uniform vec2  uBed;',
  'uniform float uDraft;',
  'uniform float uInt;',
  'varying mediump vec2 vQ;varying mediump vec3 vCol;varying mediump float vI;varying mediump float vCore;',
  'const float TAU=6.2831853;',
  'const float W=0.10471976;',
  'const vec3 C0=vec3(0.42,0.035,0.006);',
  'const vec3 C1=vec3(1.00,0.150,0.020);',
  'const vec3 C2=vec3(1.00,0.420,0.070);',
  'const vec3 C3=vec3(1.00,0.700,0.230);',
  'const vec3 C4=vec3(1.00,0.930,0.720);',
  'vec3 ramp(float T){',
  ' vec3 c=mix(C0,C1,smoothstep(0.00,0.30,T));',
  ' c=mix(c,C2,smoothstep(0.26,0.58,T));',
  ' c=mix(c,C3,smoothstep(0.55,0.86,T));',
  ' c=mix(c,C4,smoothstep(0.80,0.99,T));',
  ' return c;}',
  'void main(){',
  ' float bedT=aSeedA.x,y0=aSeedA.y,rate=aSeedA.z,phase=aSeedA.w;',
  ' float riseN=aSeedB.x,dk=aSeedB.y,swayA=aSeedB.z,sizePx=aSeedB.w;',
  ' float bright=aSeedC.x,kind=aSeedC.y,plume=aSeedC.z,xJit=aSeedC.w;',
  ' float life=fract(uT*rate+phase);',
  ' float r1=fract(phase*127.1);',
  ' float r2=fract(phase*311.7+0.37);',
  ' float ex=exp(-dk*life);',
  ' float climb=1.0-ex;',
  ' float y=y0+riseN*climb+plume*life;',
  ' float x0=mix(uBed.x,uBed.y,bedT)+xJit*(1.0-2.0*bedT);',
  ' float ph=life*TAU;',
  ' float m=0.70+1.90*r1;',
  ' float sway=0.62*sin(ph*m+phase*TAU)+0.38*sin(ph*m*1.87+r2*TAU)',
  '          +0.55*sin(uT*(W*7.0)+phase*29.0);',
  ' float ar=uRes.x/uRes.y;',
  ' float x=x0+(sway*swayA*(0.25+1.50*climb)+uDraft*0.075*climb)/clamp(ar,0.90,2.00);',
  ' float f1=0.62*sin(uT*(W*250.0)+phase*41.0);',
  ' float f2=0.38*sin(uT*(W*317.0)+r1*53.0);',
  ' float s=max(sin(uT*(W*47.0)+phase*73.0),0.0);',
  ' float s2=s*s;float s4=s2*s2;float s8=s4*s4;float s16=s8*s8;',
  ' float crack=s16*s8*s2;',
  ' float depth=mix(0.34,0.16,kind);',
  ' float flick=(1.0-depth)+depth*(f1+f2)+0.80*crack*(1.0-0.5*kind);',
  ' float hot=0.72+0.28*r2;',
  ' float temp=pow(max(1.0-life,0.0),1.90)*hot;',
  ' temp=clamp(temp*mix(1.30,0.85,kind),0.0,1.0);',
  ' vCol=ramp(temp)*(0.16+1.50*pow(temp,1.70))*bright;',
  ' float a=smoothstep(0.0,0.045,life)*(1.0-smoothstep(0.86,1.0,life));',
  ' a*=1.0-smoothstep(0.35,0.92,y);',
  ' vec2 g=abs(vec2(x,y)-uGuard.xy)/max(uGuard.zw,vec2(1e-3));',
  ' a*=mix(0.10,1.0,smoothstep(0.85,1.75,max(g.x,g.y)));',
  ' vI=clamp(a*flick,0.0,1.60)*uInt;',
  ' float vnow=(riseN*dk*ex+plume)*rate;',
  ' float sf=clamp(vnow*2.20,0.0,1.0)*(1.0-kind);',
  ' float shrink=mix(1.0,0.45,smoothstep(0.10,1.0,life));',
  ' float px=sizePx*uDpr*shrink*(0.88+0.22*flick);',
  ' float corePx=max(1.5,(0.90+1.80*kind)*uDpr*(0.80+0.60*temp));',
  ' vCore=clamp(px/corePx,1.0,9.0);',
  ' vec2 hs=vec2(px,px*(1.15+2.00*sf))/uRes*2.0;',
  ' vQ=aQuad;',
  ' gl_Position=vec4(vec2(x,y)+aQuad*hs,0.0,1.0);}',
].join('\n');

const EFS = [
  'precision mediump float;',
  'varying mediump vec2 vQ;varying mediump vec3 vCol;varying mediump float vI;varying mediump float vCore;',
  'void main(){',
  ' float h=max(0.0,1.0-dot(vQ,vQ));',
  ' float halo=h*h;',
  ' vec2 qc=vQ*vCore;',
  ' float c=max(0.0,1.0-dot(qc,qc));',
  ' float core=c*c*c;',
  ' float a=(halo*0.30+core)*vI;',
  ' gl_FragColor=vec4(vCol*a,a);}',
].join('\n');

const EMB_MAX = 200;
const EMB_LOOP = 60.0;
const EMB_STRIDE = 56;

function buildEmbers(): Float32Array {
  const data = new Float32Array(EMB_MAX * 6 * 14);
  const CX = [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1];
  let seed = 20260729;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  let o = 0;
  for (let i = 0; i < EMB_MAX; i++) {
    const r = rnd();
    let k: number, riseN: number, dk: number, swayA: number, sizePx: number, bright: number, kind: number, plume: number, y0: number;
    if (r < 0.45) {
      k = 34 + Math.floor(rnd() * 67);
      riseN = 0.10 + rnd() * 0.22;
      dk = 3.4 + rnd() * 2.6;
      swayA = 0.020 + rnd() * 0.030;
      sizePx = 1.6 + rnd() * 1.9;
      bright = 0.85 + rnd() * 0.85;
      kind = 0.0;
      plume = 0.0;
      y0 = -1.03 + Math.pow(rnd(), 2.2) * 0.10;
    } else if (r < 0.86) {
      k = 11 + Math.floor(rnd() * 17);
      riseN = 1.30 + Math.pow(rnd(), 1.3) * 1.60;
      dk = 1.1 + rnd() * 1.3;
      swayA = 0.075 + rnd() * 0.13;
      sizePx = 2.6 + rnd() * 4.0;
      bright = 0.70 + Math.pow(rnd(), 1.4) * 1.10;
      kind = 0.35 + rnd() * 0.25;
      plume = 0.06 + rnd() * 0.10;
      y0 = -1.05 + Math.pow(rnd(), 1.9) * 0.16;
    } else {
      k = 4 + Math.floor(rnd() * 5);
      riseN = 1.80 + rnd() * 1.60;
      dk = 0.45 + rnd() * 0.50;
      swayA = 0.11 + rnd() * 0.18;
      sizePx = 6.5 + rnd() * 6.5;
      bright = 0.55 + rnd() * 0.55;
      kind = 0.80 + rnd() * 0.20;
      plume = 0.10 + rnd() * 0.14;
      y0 = -1.06 + Math.pow(rnd(), 1.5) * 0.20;
    }
    const bedT = rnd() < 0.5 ? 0.0 : 1.0;
    const xJit = Math.pow(rnd(), 1.8) * 0.38 - Math.pow(rnd(), 2.5) * 0.11;
    const phase = rnd();
    const rate = k / EMB_LOOP;
    for (let v = 0; v < 6; v++) {
      data[o++] = CX[v * 2];
      data[o++] = CX[v * 2 + 1];
      data[o++] = bedT;
      data[o++] = y0;
      data[o++] = rate;
      data[o++] = phase;
      data[o++] = riseN;
      data[o++] = dk;
      data[o++] = swayA;
      data[o++] = sizePx;
      data[o++] = bright;
      data[o++] = kind;
      data[o++] = plume;
      data[o++] = xJit;
    }
  }
  return data;
}

export const McBrosEmberCanvas: React.FC<McBrosEmberCanvasProps> = ({ cardRef }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const cv = canvasRef.current;
    if (!cv) return;

    const gl =
      (cv.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false }) as WebGLRenderingContext | null) ||
      (cv.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return;

    const compileShader = (type: number, src: string) => {
      const s = gl.createShader(type);
      if (!s) throw new Error('createShader failed');
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s) || 'shader compile failed';
        gl.deleteShader(s);
        throw new Error(log);
      }
      return s;
    };

    const linkProgram = (vsrc: string, fsrc: string, attrs: string[]) => {
      const p = gl.createProgram();
      if (!p) throw new Error('createProgram failed');
      const vs = compileShader(gl.VERTEX_SHADER, vsrc);
      const fs = compileShader(gl.FRAGMENT_SHADER, fsrc);
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      for (let i = 0; i < attrs.length; i++) gl.bindAttribLocation(p, i, attrs[i]);
      gl.linkProgram(p);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(p) || 'program link failed';
        gl.deleteProgram(p);
        throw new Error(log);
      }
      return p;
    };

    let disposed = false;
    let running = true;
    let started = false;
    let raf = 0;
    let last = 0;
    let t0 = 0;
    let dpr = 1;
    let texAR = 0;
    let bedL = -0.9;
    let bedR = 0.9;
    let gCx = 0.0;
    let gCy = 0.0;
    let gHx = 0.36;
    let gHy = 0.56;

    let prog: WebGLProgram | null = null;
    let buf: WebGLBuffer | null = null;
    let tex: WebGLTexture | null = null;

    let emb: {
      prog: WebGLProgram;
      buf: WebGLBuffer;
      n: number;
      uT: WebGLUniformLocation | null;
      uRes: WebGLUniformLocation | null;
      uDpr: WebGLUniformLocation | null;
      uGuard: WebGLUniformLocation | null;
      uBed: WebGLUniformLocation | null;
      uDraft: WebGLUniformLocation | null;
      uInt: WebGLUniformLocation | null;
    } | null = null;
    let embChecked = false;

    try {
      prog = linkProgram(VS, FS, ['aPos']);
      buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    } catch {
      return;
    }

    const uTex = gl.getUniformLocation(prog, 'uTex');
    const uRes = gl.getUniformLocation(prog, 'uRes');
    const uTexRes = gl.getUniformLocation(prog, 'uTexRes');
    const uTime = gl.getUniformLocation(prog, 'uTime');
    const uAmp = gl.getUniformLocation(prog, 'uAmp');

    try {
      const pe = linkProgram(EVS, EFS, ['aQuad', 'aSeedA', 'aSeedB', 'aSeedC']);
      const eb = gl.createBuffer();
      if (eb) {
        gl.bindBuffer(gl.ARRAY_BUFFER, eb);
        gl.bufferData(gl.ARRAY_BUFFER, buildEmbers(), gl.STATIC_DRAW);
        emb = {
          prog: pe,
          buf: eb,
          n: 0,
          uT: gl.getUniformLocation(pe, 'uT'),
          uRes: gl.getUniformLocation(pe, 'uRes'),
          uDpr: gl.getUniformLocation(pe, 'uDpr'),
          uGuard: gl.getUniformLocation(pe, 'uGuard'),
          uBed: gl.getUniformLocation(pe, 'uBed'),
          uDraft: gl.getUniformLocation(pe, 'uDraft'),
          uInt: gl.getUniformLocation(pe, 'uInt'),
        };
        gl.useProgram(pe);
        gl.uniform1f(emb.uInt, 0.92);
      }
    } catch {
      emb = null;
    }
    gl.useProgram(prog);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      running = false;
      setReady(false);
      if (raf) cancelAnimationFrame(raf);
    };
    cv.addEventListener('webglcontextlost', onContextLost, false);

    const updateBeds = () => {
      const ra = cv.width / Math.max(1, cv.height);
      const sx = ra > texAR ? 1.0 : ra / texAR;
      const t = Math.min(1, Math.max(0, (1.6 - ra) / 0.8));
      const narrow = t * t * (3.0 - 2.0 * t);
      const ctr = 0.5 + (1.0 - sx) * 0.5 * narrow;
      let L = ((0.07 - ctr) / sx + 0.5) * 2.0 - 1.0;
      let R = ((0.93 - ctr) / sx + 0.5) * 2.0 - 1.0;
      if (L < -1.1) L = R - 0.45;
      if (R > 1.1) R = L + 0.45;
      bedL = Math.max(-1.0, Math.min(1.0, L));
      bedR = Math.max(-1.0, Math.min(1.0, R));
    };

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const cw = cv.clientWidth || window.innerWidth || 1;
      const ch = cv.clientHeight || window.innerHeight || 1;
      const w = Math.max(1, Math.round(cw * dpr));
      const h = Math.max(1, Math.round(ch * dpr));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
        gl.viewport(0, 0, w, h);
      }
      const lo = navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4 ? 0.7 : 1.0;
      if (emb) emb.n = Math.max(60, Math.min(EMB_MAX, Math.round(((cw * ch) / 6000) * lo)));

      const cardEl = cardRef?.current;
      if (cardEl) {
        const rect = cardEl.getBoundingClientRect();
        const cxPx = rect.left + rect.width * 0.5;
        const cyPx = rect.top + rect.height * 0.5;
        gCx = (cxPx / cw) * 2.0 - 1.0;
        gCy = 1.0 - (cyPx / ch) * 2.0;
        gHx = Math.min(0.94, Math.max(0.20, rect.width / cw));
        gHy = Math.min(0.85, Math.max(0.24, rect.height / ch));
      } else {
        gCx = 0.0;
        gCy = 0.04;
        gHx = Math.min(0.94, Math.max(0.28, Math.min(cw * 0.9, 480) / cw));
        gHy = Math.min(0.68, Math.max(0.32, 280 / (ch * 0.5)));
      }
      if (texAR > 0) updateBeds();
    };

    const frame = (ts: number) => {
      if (!t0) t0 = ts;
      if (ts - last < 33) return;
      last = ts;
      resize();
      const t = (ts - t0) * 0.001;
      const draft = 0.62 * Math.sin(t * 0.21) + 0.38 * Math.sin(t * 0.37 + 1.7);

      // Pass 1: opaque photo + rising FBM heat shimmer
      gl.disable(gl.BLEND);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(0);
      gl.disableVertexAttribArray(1);
      gl.disableVertexAttribArray(2);
      gl.disableVertexAttribArray(3);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(uRes, cv.width, cv.height);
      gl.uniform1f(uTime, t);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pass 2: premultiplied additive flying GPU embers
      if (emb && emb.n) {
        gl.useProgram(emb.prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, emb.buf);
        gl.enableVertexAttribArray(0);
        gl.enableVertexAttribArray(1);
        gl.enableVertexAttribArray(2);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, EMB_STRIDE, 0);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, EMB_STRIDE, 8);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, EMB_STRIDE, 24);
        gl.vertexAttribPointer(3, 4, gl.FLOAT, false, EMB_STRIDE, 40);
        gl.uniform1f(emb.uT, t % EMB_LOOP);
        gl.uniform2f(emb.uRes, cv.width, cv.height);
        gl.uniform1f(emb.uDpr, dpr);
        gl.uniform4f(emb.uGuard, gCx, gCy, gHx, gHy);
        gl.uniform2f(emb.uBed, bedL, bedR);
        gl.uniform1f(emb.uDraft, draft);
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
        if (!embChecked) {
          for (let g = 0; g < 8 && gl.getError() !== gl.NO_ERROR; g++) {}
        }
        gl.drawArrays(gl.TRIANGLES, 0, emb.n * 6);
        gl.disable(gl.BLEND);
        if (!embChecked) {
          embChecked = true;
          const eerr = gl.getError();
          if (eerr !== gl.NO_ERROR && eerr !== 0x9242) emb = null;
        }
      }
      setReady((prev) => (prev ? prev : true));
    };

    const loop = (ts: number) => {
      if (!running || disposed) return;
      raf = requestAnimationFrame(loop);
      try {
        frame(ts);
      } catch {
        running = false;
        if (raf) cancelAnimationFrame(raf);
        setReady(false);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        if (raf) cancelAnimationFrame(raf);
      } else if (started && !disposed) {
        running = true;
        last = 0;
        raf = requestAnimationFrame(loop);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const img = new Image();
    img.onload = () => {
      if (disposed) return;
      try {
        tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
        gl.useProgram(prog);
        gl.uniform1i(uTex, 0);
        gl.uniform2f(uTexRes, img.width, img.height);
        gl.uniform1f(uAmp, 0.045);
        texAR = img.width / Math.max(1, img.height);
        resize();
        window.addEventListener('resize', resize, { passive: true });
        window.addEventListener('orientationchange', resize, { passive: true });
        started = true;
        raf = requestAnimationFrame(loop);
      } catch {
        // Leave static ember photo visible underneath
      }
    };
    img.src = embersPhoto;

    return () => {
      disposed = true;
      running = false;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
      cv.removeEventListener('webglcontextlost', onContextLost);
      try {
        if (tex) gl.deleteTexture(tex);
        if (buf) gl.deleteBuffer(buf);
        if (prog) gl.deleteProgram(prog);
        if (emb) {
          gl.deleteBuffer(emb.buf);
          gl.deleteProgram(emb.prog);
        }
      } catch {
        // Ignore cleanup errors if context is already lost
      }
    };
  }, [cardRef]);

  return (
    <>
      {/* Static high-res ember backdrop (instant paint + reduced-motion / WebGL fallback) */}
      <div
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none bg-[#0B0D10] bg-cover bg-center"
        style={{ backgroundImage: `url(${embersPhoto})` }}
      />
      {/* Dual-pass WebGL heat shimmer + 200 closed-form flying GPU embers */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={`fixed inset-0 w-full h-full pointer-events-none transition-opacity duration-700 ${
          ready ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </>
  );
};
