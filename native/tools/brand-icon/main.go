// Command brand-icon renders the supersampled H音乐厅 app and tray icons
// directly into build/icon-1024.png, build/icon.png and build/tray.png.
package main

import (
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"

	"golang.org/x/image/draw"
)

type rgb struct{ r, g, b float64 }

func lerpColor(a, b rgb, t float64) rgb {
	t = math.Max(0, math.Min(1, t))
	return rgb{
		r: a.r + (b.r-a.r)*t,
		g: a.g + (b.g-a.g)*t,
		b: a.b + (b.b-a.b)*t,
	}
}

func waveGradient(t float64) rgb {
	cyan := rgb{56, 189, 248}
	indigo := rgb{129, 140, 248}
	pink := rgb{244, 114, 182}
	if t < 0.5 {
		return lerpColor(cyan, indigo, t*2)
	}
	return lerpColor(indigo, pink, (t-0.5)*2)
}

// sdRoundedBox returns the signed distance from (px, py) to a rounded box
// centered at (cx, cy) with half-extents (hx, hy) and corner radius r.
func sdRoundedBox(px, py, cx, cy, hx, hy, r float64) float64 {
	dx := math.Abs(px-cx) - (hx - r)
	dy := math.Abs(py-cy) - (hy - r)
	ox := math.Max(dx, 0)
	oy := math.Max(dy, 0)
	return math.Hypot(ox, oy) + math.Min(math.Max(dx, dy), 0) - r
}

func distToSegment(px, py, ax, ay, bx, by float64) (float64, float64) {
	vx, vy := bx-ax, by-ay
	wx, wy := px-ax, py-ay
	lenSq := vx*vx + vy*vy
	if lenSq <= 1e-9 {
		return math.Hypot(px-ax, py-ay), 0
	}
	t := math.Max(0, math.Min(1, (wx*vx+wy*vy)/lenSq))
	cx := ax + vx*t
	cy := ay + vy*t
	return math.Hypot(px-cx, py-cy), t
}

func waveY(x float64) float64 {
	// Maps x in [170, 342] onto a smooth concert harmonic S-wave across y=256.
	t := (x - 170.0) / 172.0
	return 256.0 - 18.0*math.Sin(t*math.Pi*2.0) - 8.0*(t-0.5)
}

func distToWave(px, py float64) (float64, float64) {
	const steps = 48
	bestD := math.Inf(1)
	bestT := 0.0
	prevX := 170.0
	prevY := waveY(prevX)
	for i := 1; i <= steps; i++ {
		t := float64(i) / steps
		x := 170.0 + 172.0*t
		y := waveY(x)
		d, segT := distToSegment(px, py, prevX, prevY, x, y)
		if d < bestD {
			bestD = d
			bestT = (float64(i-1) + segT) / steps
		}
		prevX, prevY = x, y
	}
	return bestD, bestT
}

func smoothstep(edge0, edge1, x float64) float64 {
	t := math.Max(0, math.Min(1, (x-edge0)/(edge1-edge0)))
	return t * t * (3 - 2*t)
}

func blendOver(r, g, b, a float64, c rgb, ca float64) (float64, float64, float64, float64) {
	ca = math.Max(0, math.Min(1, ca))
	outA := ca + a*(1-ca)
	if outA <= 1e-6 {
		return 0, 0, 0, 0
	}
	outR := (c.r*ca + r*a*(1-ca)) / outA
	outG := (c.g*ca + g*a*(1-ca)) / outA
	outB := (c.b*ca + b*a*(1-ca)) / outA
	return outR, outG, outB, outA
}

func renderMaster(size int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	scale := 512.0 / float64(size)
	for py := 0; py < size; py++ {
		for px := 0; px < size; px++ {
			x := (float64(px) + 0.5) * scale
			y := (float64(py) + 0.5) * scale

			dBg := sdRoundedBox(x, y, 256, 256, 232, 232, 112)
			bgMask := 1.0 - smoothstep(-0.8, 0.8, dBg)
			if bgMask <= 0.001 {
				img.SetRGBA(px, py, color.RGBA{})
				continue
			}

			// Obsidian-indigo base gradient
			diag := math.Max(0, math.Min(1, (x+y-120)/760.0))
			base := lerpColor(rgb{25, 31, 54}, rgb{8, 10, 17}, diag)

			// Soft radial aurora blooms inside squircle
			dCenter := math.Hypot((x-256)/210, (y-248)/210)
			if dCenter < 1.2 {
				glow := math.Pow(math.Max(0, 1-dCenter/1.2), 2.1) * 0.34
				base = lerpColor(base, rgb{56, 189, 248}, glow)
			}
			dRight := math.Hypot((x-335)/180, (y-310)/180)
			if dRight < 1.2 {
				glow := math.Pow(math.Max(0, 1-dRight/1.2), 2.2) * 0.22
				base = lerpColor(base, rgb{244, 114, 182}, glow)
			}

			r, g, b, a := base.r, base.g, base.b, bgMask

			// Specular rim border
			rimDist := math.Abs(dBg + 2.0)
			if rimDist < 3.0 {
				rimAlpha := (1.0 - smoothstep(0.6, 2.6, rimDist)) * 0.42 * bgMask
				rimCol := waveGradient(math.Max(0, math.Min(1, (x+y-100)/820)))
				r, g, b, a = blendOver(r, g, b, a, rimCol, rimAlpha)
			}

			// Concert hall acoustic arch rings
			archD := math.Hypot(x-256, (y-218)/0.88)
			if y < 236 {
				for _, archR := range []float64{142, 118} {
					ring := math.Abs(archD - archR)
					if ring < 3.5 {
						alpha := (1.0 - smoothstep(0.8, 2.8, ring)) * 0.20 * bgMask
						col := waveGradient((x - 114) / 284.0)
						r, g, b, a = blendOver(r, g, b, a, col, alpha)
					}
				}
			}

			// Left & Right H pillars + center harmonic wave
			dLeft := sdRoundedBox(x, y, 170, 256, 22, 120, 22)
			dRightP := sdRoundedBox(x, y, 342, 256, 22, 120, 22)
			dWave, wt := distToWave(x, y)
			dWaveBody := dWave - 12.0

			// Neon aura around the H glyph
			dGlyph := math.Min(math.Min(dLeft, dRightP), dWaveBody)
			if dGlyph > 0 && dGlyph < 44 {
				aura := math.Exp(-dGlyph/14.0) * 0.38 * bgMask
				col := waveGradient(math.Max(0, math.Min(1, (x-148)/216.0)))
				r, g, b, a = blendOver(r, g, b, a, col, aura)
			}

			// Center wave bridge
			if dWaveBody < 1.2 {
				wMask := (1.0 - smoothstep(-0.8, 0.8, dWaveBody)) * bgMask
				r, g, b, a = blendOver(r, g, b, a, waveGradient(wt), wMask)
			}

			// Left pillar
			if dLeft < 1.2 {
				lMask := (1.0 - smoothstep(-0.8, 0.8, dLeft)) * bgMask
				t := math.Max(0, math.Min(1, (y-136)/240.0))
				col := lerpColor(rgb{224, 242, 254}, rgb{56, 189, 248}, t*0.85)
				if t > 0.6 {
					col = lerpColor(col, rgb{99, 102, 241}, (t-0.6)/0.4*0.65)
				}
				r, g, b, a = blendOver(r, g, b, a, col, lMask)
			}

			// Right pillar
			if dRightP < 1.2 {
				rMask := (1.0 - smoothstep(-0.8, 0.8, dRightP)) * bgMask
				t := math.Max(0, math.Min(1, (y-136)/240.0))
				col := lerpColor(rgb{252, 231, 243}, rgb{167, 139, 250}, t*0.85)
				if t > 0.55 {
					col = lerpColor(col, rgb{244, 114, 182}, (t-0.55)/0.45*0.75)
				}
				r, g, b, a = blendOver(r, g, b, a, col, rMask)
			}

			// Center resonant pearl dot
			dDot := math.Hypot(x-256, y-256) - 8.5
			if dDot < 1.2 {
				dotMask := (1.0 - smoothstep(-0.8, 0.8, dDot)) * bgMask
				r, g, b, a = blendOver(r, g, b, a, rgb{248, 250, 252}, dotMask)
			}

			img.SetRGBA(px, py, color.RGBA{
				R: uint8(math.Round(r * a)),
				G: uint8(math.Round(g * a)),
				B: uint8(math.Round(b * a)),
				A: uint8(math.Round(a * 255)),
			})
		}
	}
	return img
}

func renderTray(size int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	scale := 32.0 / float64(size)
	for py := 0; py < size; py++ {
		for px := 0; px < size; px++ {
			x := (float64(px) + 0.5) * scale
			y := (float64(py) + 0.5) * scale
			dBox := math.Abs(sdRoundedBox(x, y, 16, 16, 13.5, 13.5, 7.0)) - 1.1
			dL, _ := distToSegment(x, y, 10, 9, 10, 23)
			dR, _ := distToSegment(x, y, 22, 9, 22, 23)
			dP := math.Min(dL, dR) - 1.4
			dW := math.Abs(y-(16.0-2.0*math.Sin((x-10.0)/12.0*math.Pi*2.0))) - 1.2
			if x < 10 || x > 22 {
				dW = 10
			}
			d := math.Min(dBox, math.Min(dP, dW))
			alpha := 1.0 - smoothstep(-0.35, 0.35, d)
			img.SetRGBA(px, py, color.RGBA{A: uint8(math.Round(alpha * 255))})
		}
	}
	return img
}

func writePNG(path string, img image.Image) {
	f, err := os.Create(path)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		panic(err)
	}
}

func downsample(src image.Image, size int) *image.RGBA {
	dst := image.NewRGBA(image.Rect(0, 0, size, size))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Over, nil)
	return dst
}

func main() {
	root := filepath.Join("..", "build")
	if _, err := os.Stat(root); err != nil {
		panic(err)
	}
	master := renderMaster(1024)
	writePNG(filepath.Join(root, "icon-1024.png"), master)
	writePNG(filepath.Join(root, "icon.png"), downsample(master, 256))
	writePNG(filepath.Join(root, "tray.png"), renderTray(64))
}
