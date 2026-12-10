import { useEffect, useRef, type MouseEvent } from 'react'
import type { VoicePhase } from '#shared/protocol/voice.ts'
import { useStill } from '@/app/still.ts'
import { QUIET_AUDIO_LEVELS, type AudioLevels } from './audio.ts'
import { ORB_FRAGMENT_SHADER, ORB_VERTEX_SHADER } from './orb-shader.ts'

export interface VoiceOrbProps {
  phase: VoicePhase
  /** Imperative audio level sampler called every animation frame without triggering React renders. */
  sampleLevels: () => AudioLevels
  /** Optional click handler (e.g. pause/resume or interrupt). */
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  className?: string
  size?: number
}

interface Uniforms {
  uResolution: WebGLUniformLocation | null
  uTime: WebGLUniformLocation | null
  uIgnition: WebGLUniformLocation | null
  uInputEnergy: WebGLUniformLocation | null
  uOutputEnergy: WebGLUniformLocation | null
  uBass: WebGLUniformLocation | null
  uMid: WebGLUniformLocation | null
  uTreble: WebGLUniformLocation | null
  uListening: WebGLUniformLocation | null
  uThinking: WebGLUniformLocation | null
  uSpeaking: WebGLUniformLocation | null
  uPaused: WebGLUniformLocation | null
  uConnecting: WebGLUniformLocation | null
  uStill: WebGLUniformLocation | null
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function createOrbProgram(gl: WebGL2RenderingContext): { program: WebGLProgram; uniforms: Uniforms } | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, ORB_VERTEX_SHADER)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, ORB_FRAGMENT_SHADER)
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    return null
  }
  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  const loc = (name: string) => gl.getUniformLocation(program, name)
  return {
    program,
    uniforms: {
      uResolution: loc('uResolution'),
      uTime: loc('uTime'),
      uIgnition: loc('uIgnition'),
      uInputEnergy: loc('uInputEnergy'),
      uOutputEnergy: loc('uOutputEnergy'),
      uBass: loc('uBass'),
      uMid: loc('uMid'),
      uTreble: loc('uTreble'),
      uListening: loc('uListening'),
      uThinking: loc('uThinking'),
      uSpeaking: loc('uSpeaking'),
      uPaused: loc('uPaused'),
      uConnecting: loc('uConnecting'),
      uStill: loc('uStill'),
    },
  }
}

function drawFallbackOrb(ctx: CanvasRenderingContext2D, width: number, height: number, t: number, energy: number, phase: VoicePhase): void {
  ctx.clearRect(0, 0, width, height)
  const cx = width / 2
  const cy = height / 2
  const radius = Math.min(width, height) * (0.22 + energy * 0.025)
  const paused = phase === 'paused'

  const aura = ctx.createRadialGradient(cx, cy, radius * 0.2, cx, cy, radius * 2.2)
  aura.addColorStop(0, paused ? 'rgba(166, 222, 255, 0.28)' : 'rgba(117, 250, 204, 0.34)')
  aura.addColorStop(0.5, 'rgba(163, 143, 255, 0.16)')
  aura.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = aura
  ctx.fillRect(0, 0, width, height)

  const core = ctx.createRadialGradient(cx - radius * 0.3, cy - radius * 0.35, radius * 0.08, cx, cy, radius)
  core.addColorStop(0, 'rgba(245, 252, 255, 0.92)')
  core.addColorStop(0.35, phase === 'thinking' ? 'rgba(164, 144, 255, 0.85)' : 'rgba(117, 250, 204, 0.78)')
  core.addColorStop(0.78, 'rgba(12, 34, 62, 0.94)')
  core.addColorStop(1, 'rgba(166, 222, 255, 0.72)')
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.fillStyle = core
  ctx.fill()

  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(-0.34 + Math.sin(t * 0.3) * 0.14)
  ctx.strokeStyle = 'rgba(166, 222, 255, 0.55)'
  ctx.lineWidth = Math.max(1.5, width * 0.005)
  ctx.beginPath()
  ctx.ellipse(0, 0, radius * 1.48, radius * 0.52, 0, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
}

/** Resize the existing drawing buffer only when its pixel dimensions change (including a move across displays). */
export function sizeOrbBuffer(canvas: Pick<HTMLCanvasElement, 'width' | 'height'>, size: number, dpr: number) {
  const pixels = Math.max(1, Math.round(size * Math.min(dpr || 1, 2)))
  if (canvas.width !== pixels || canvas.height !== pixels) {
    canvas.width = pixels
    canvas.height = pixels
  }
  return pixels
}

/**
 * Interactive 60fps WebGL2 refractive & diffractive Voice Orb.
 * Uses exponential smoothing over real-time mic & output FFT bands and state weights
 * so visual transitions feel fluid and weightless without triggering React re-renders.
 */
export function VoiceOrb({ phase, sampleLevels, onClick, disabled, className, size = 340 }: VoiceOrbProps) {
  const still = useStill()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const phaseRef = useRef<VoicePhase>(phase)
  const stillRef = useRef(still)
  const samplerRef = useRef(sampleLevels)

  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  useEffect(() => {
    stillRef.current = still
  }, [still])

  useEffect(() => {
    samplerRef.current = sampleLevels
  }, [sampleLevels])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    let side = canvas.clientWidth
    const resize = new ResizeObserver(([entry]) => { if (entry) side = entry.contentRect.width })
    resize.observe(canvas)
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    })
    const compiled = gl ? createOrbProgram(gl) : null
    const vao = gl && compiled ? gl.createVertexArray() : null
    const ctx2d = !compiled ? canvas.getContext('2d') : null

    const smooth = {
      inputEnergy: 0,
      outputEnergy: 0,
      bass: 0,
      mid: 0,
      treble: 0,
      listening: 0,
      thinking: 0,
      speaking: 0,
      paused: 0,
      connecting: 1,
      still: stillRef.current ? 1 : 0,
    }

    let rafId = 0
    let startAt = performance.now()
    let prevAt = startAt
    let disposed = false

    const tick = (now: number) => {
      if (disposed) return
      const pixelSize = sizeOrbBuffer(canvas, side, window.devicePixelRatio)
      const dt = Math.min(0.05, Math.max(0.001, (now - prevAt) / 1000))
      prevAt = now
      const elapsed = (now - startAt) / 1000

      // Smooth ignition diffraction wave over the first 1.2s of entering voice mode
      const ignition = stillRef.current ? 0 : Math.max(0, 1 - elapsed / 1.25)

      const levels = samplerRef.current ? samplerRef.current() : QUIET_AUDIO_LEVELS
      const currentPhase = phaseRef.current

      // Fast attack, fluid decay for crisp audio responsiveness
      const attack = 1 - Math.exp(-dt * 18)
      const release = 1 - Math.exp(-dt * 7.5)
      const morph = 1 - Math.exp(-dt * 5.2)

      const step = (cur: number, target: number) => cur + (target - cur) * (target > cur ? attack : release)

      const rawBass = Math.max(levels.outputBass * 1.15, levels.inputBass)
      const rawMid = Math.max(levels.outputMid * 1.15, levels.inputMid)
      const rawTreble = Math.max(levels.outputTreble * 1.15, levels.inputTreble)

      smooth.inputEnergy = step(smooth.inputEnergy, levels.inputEnergy)
      smooth.outputEnergy = step(smooth.outputEnergy, levels.outputEnergy)
      smooth.bass = step(smooth.bass, Math.min(1, rawBass))
      smooth.mid = step(smooth.mid, Math.min(1, rawMid))
      smooth.treble = step(smooth.treble, Math.min(1, rawTreble))

      smooth.listening += ((currentPhase === 'listening' ? 1 : 0) - smooth.listening) * morph
      smooth.thinking += ((currentPhase === 'thinking' ? 1 : 0) - smooth.thinking) * morph
      smooth.speaking += ((currentPhase === 'speaking' ? 1 : 0) - smooth.speaking) * morph
      smooth.paused += ((currentPhase === 'paused' ? 1 : 0) - smooth.paused) * morph
      smooth.connecting += ((currentPhase === 'connecting' ? 1 : 0) - smooth.connecting) * morph
      smooth.still += ((stillRef.current ? 1 : 0) - smooth.still) * morph

      if (gl && compiled) {
        gl.viewport(0, 0, pixelSize, pixelSize)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.useProgram(compiled.program)

        const { uniforms } = compiled
        gl.uniform2f(uniforms.uResolution, pixelSize, pixelSize)
        gl.uniform1f(uniforms.uTime, elapsed)
        gl.uniform1f(uniforms.uIgnition, ignition)
        gl.uniform1f(uniforms.uInputEnergy, smooth.inputEnergy)
        gl.uniform1f(uniforms.uOutputEnergy, smooth.outputEnergy)
        gl.uniform1f(uniforms.uBass, smooth.bass)
        gl.uniform1f(uniforms.uMid, smooth.mid)
        gl.uniform1f(uniforms.uTreble, smooth.treble)
        gl.uniform1f(uniforms.uListening, smooth.listening)
        gl.uniform1f(uniforms.uThinking, smooth.thinking)
        gl.uniform1f(uniforms.uSpeaking, smooth.speaking)
        gl.uniform1f(uniforms.uPaused, smooth.paused)
        gl.uniform1f(uniforms.uConnecting, smooth.connecting)
        gl.uniform1f(uniforms.uStill, smooth.still)

        if (vao) gl.bindVertexArray(vao)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        if (vao) gl.bindVertexArray(null)
      } else if (ctx2d) {
        drawFallbackOrb(ctx2d, pixelSize, pixelSize, elapsed, Math.max(smooth.inputEnergy, smooth.outputEnergy), currentPhase)
      }

      if (!document.hidden) {
        rafId = requestAnimationFrame(tick)
      }
    }

    const onVisibility = () => {
      if (!document.hidden && !disposed) {
        prevAt = performance.now()
        cancelAnimationFrame(rafId)
        rafId = requestAnimationFrame(tick)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    rafId = requestAnimationFrame(tick)

    return () => {
      disposed = true
      resize.disconnect()
      cancelAnimationFrame(rafId)
      document.removeEventListener('visibilitychange', onVisibility)
      if (gl && compiled) {
        if (vao) gl.deleteVertexArray(vao)
        gl.deleteProgram(compiled.program)
      }
    }
  }, [])

  const ariaLabel =
    phase === 'idle' ? 'Voice mode ready. Click to start.' : phase === 'speaking'
      ? 'Hobkin is speaking. Click to interrupt.'
      : phase === 'paused'
        ? 'Voice mode paused. Click to resume listening.'
        : 'Voice mode active. Click to pause microphone.'

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
      // The flex slot supplies both size query axes; keep the orb square even when chips/words take more rows.
      style={{ width: size, height: size, maxWidth: '100cqmin', maxHeight: '100cqmin' }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="block size-full select-none"
      />
    </button>
  )
}
