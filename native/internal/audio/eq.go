package audio

import "math"

// EQBandCount is the number of bands in the graphic equalizer.
const EQBandCount = 10

// EQFrequencies defines the center frequencies (Hz) for each equalizer band.
var EQFrequencies = [EQBandCount]float64{31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000}

// EQConfig holds the active equalizer settings.
type EQConfig struct {
	Enabled bool                `json:"enabled"`
	Preset  string              `json:"preset"`
	Gains   [EQBandCount]float64 `json:"gains"`
}

// EQPresets returns the built-in equalizer presets in dB (-12..+12).
func EQPresets() map[string][EQBandCount]float64 {
	return map[string][EQBandCount]float64{
		"flat":       {0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
		"pop":        {-1.5, 1.5, 3.5, 4.0, 2.0, -1.0, -1.5, 1.5, 3.0, 3.5},
		"rock":       {4.5, 3.5, 2.0, -1.5, -2.5, 0.5, 2.5, 3.5, 4.5, 5.0},
		"bass":       {7.0, 6.0, 4.5, 2.5, 0.5, 0, 0, 0, 0.5, 1.0},
		"vocal":      {-2.5, -2.0, -0.5, 2.5, 4.5, 5.0, 4.0, 2.0, 0.5, -1.0},
		"electronic": {5.5, 4.5, 2.0, -1.0, -1.5, 1.5, 3.0, 4.5, 5.0, 5.5},
		"classical":  {3.5, 2.5, 1.5, 0.5, -0.5, -0.5, 0.5, 2.0, 3.0, 4.0},
		"jazz":       {3.0, 2.0, 1.0, 2.5, -1.5, -1.5, 1.0, 2.5, 3.0, 3.5},
	}
}

// Sanitize clamps all band gains to [-12, +12] dB and normalizes preset names.
func (c *EQConfig) Sanitize() {
	presets := EQPresets()
	if c.Preset == "" {
		c.Preset = "flat"
	} else if c.Preset != "custom" {
		if _, ok := presets[c.Preset]; !ok {
			c.Preset = "custom"
		}
	}
	for i := range c.Gains {
		if math.IsNaN(c.Gains[i]) || math.IsInf(c.Gains[i], 0) {
			c.Gains[i] = 0
		}
		if c.Gains[i] < -12 {
			c.Gains[i] = -12
		} else if c.Gains[i] > 12 {
			c.Gains[i] = 12
		}
	}
}

type biquadBand struct {
	b0, b1, b2 float64
	a1, a2     float64
	active     bool
	x1, x2     [2]float64
	y1, y2     [2]float64
}

func (b *biquadBand) configure(sampleRate int, freq, gainDB float64) {
	if sampleRate <= 0 || math.Abs(gainDB) < 0.05 || freq >= float64(sampleRate)*0.45 {
		b.active = false
		return
	}
	const q = 1.414
	a := math.Pow(10, gainDB/40.0)
	w0 := 2.0 * math.Pi * freq / float64(sampleRate)
	sinW0 := math.Sin(w0)
	cosW0 := math.Cos(w0)
	alpha := sinW0 / (2.0 * q)

	b0 := 1.0 + alpha*a
	b1 := -2.0 * cosW0
	b2 := 1.0 - alpha*a
	a0 := 1.0 + alpha/a
	a1 := -2.0 * cosW0
	a2 := 1.0 - alpha/a

	b.b0 = b0 / a0
	b.b1 = b1 / a0
	b.b2 = b2 / a0
	b.a1 = a1 / a0
	b.a2 = a2 / a0
	b.active = true
}

func (b *biquadBand) process(ch int, x float64) float64 {
	if !b.active {
		return x
	}
	y := b.b0*x + b.b1*b.x1[ch] + b.b2*b.x2[ch] - b.a1*b.y1[ch] - b.a2*b.y2[ch]
	b.x2[ch] = b.x1[ch]
	b.x1[ch] = x
	b.y2[ch] = b.y1[ch]
	b.y1[ch] = y
	return y
}

func (b *biquadBand) resetState() {
	b.x1, b.x2, b.y1, b.y2 = [2]float64{}, [2]float64{}, [2]float64{}, [2]float64{}
}

type eqFilterBank struct {
	sampleRate int
	cfg        EQConfig
	bands      [EQBandCount]biquadBand
}

func (e *eqFilterBank) Configure(sampleRate int, cfg EQConfig) {
	cfg.Sanitize()
	rateChanged := e.sampleRate != sampleRate
	e.sampleRate = sampleRate
	e.cfg = cfg
	for i := 0; i < EQBandCount; i++ {
		if rateChanged {
			e.bands[i].resetState()
		}
		e.bands[i].configure(sampleRate, EQFrequencies[i], cfg.Gains[i])
	}
}

func (e *eqFilterBank) Process(left, right float64) (float64, float64) {
	if !e.cfg.Enabled {
		return left, right
	}
	for i := 0; i < EQBandCount; i++ {
		if e.bands[i].active {
			left = e.bands[i].process(0, left)
			right = e.bands[i].process(1, right)
		}
	}
	return left, right
}

func softLimit(x float64) float64 {
	if x > 0.95 {
		return 0.95 + 0.05*math.Tanh((x-0.95)/0.05)
	}
	if x < -0.95 {
		return -0.95 + 0.05*math.Tanh((x+0.95)/0.05)
	}
	return x
}
