package audio

import (
	"math"
	"math/bits"
)

const (
	// SpectrumWindow is the FFT input size (power of two).
	SpectrumWindow = 512
	// SpectrumBands is the number of output frequency bars.
	SpectrumBands = 32
)

var hannWindow [SpectrumWindow]float64

func init() {
	for i := 0; i < SpectrumWindow; i++ {
		hannWindow[i] = 0.5 * (1.0 - math.Cos(2.0*math.Pi*float64(i)/float64(SpectrumWindow-1)))
	}
}

// ComputeSpectrum runs an in-place 512-point radix-2 FFT and maps magnitudes
// logarithmically across 32 visual bands (30 Hz..16 kHz) normalized to [0, 1].
func ComputeSpectrum(samples [SpectrumWindow]float64, sampleRate int) [SpectrumBands]float32 {
	var out [SpectrumBands]float32
	if sampleRate <= 0 {
		sampleRate = 44100
	}

	var buf [SpectrumWindow]complex128
	for i := 0; i < SpectrumWindow; i++ {
		buf[i] = complex(samples[i]*hannWindow[i], 0)
	}

	fftInPlace(&buf)

	const half = SpectrumWindow / 2
	var mags [half]float64
	const norm = 2.0 / float64(SpectrumWindow)
	for i := 0; i < half; i++ {
		re, im := real(buf[i]), imag(buf[i])
		mags[i] = math.Hypot(re, im) * norm
	}

	minFreq := 30.0
	maxFreq := min(16000.0, float64(sampleRate)*0.48)
	if maxFreq <= minFreq {
		maxFreq = float64(sampleRate) * 0.48
	}
	binHz := float64(sampleRate) / float64(SpectrumWindow)
	ratio := maxFreq / minFreq

	for band := 0; band < SpectrumBands; band++ {
		fLow := minFreq * math.Pow(ratio, float64(band)/float64(SpectrumBands))
		fHigh := minFreq * math.Pow(ratio, float64(band+1)/float64(SpectrumBands))
		b0 := max(1, int(math.Floor(fLow/binHz)))
		b1 := max(b0, min(half-1, int(math.Ceil(fHigh/binHz))))

		peak := 0.0
		for b := b0; b <= b1; b++ {
			if mags[b] > peak {
				peak = mags[b]
			}
		}
		// Slight high-frequency tilt compensation so treble bars remain lively.
		tilt := 1.0 + 0.35*float64(band)/float64(SpectrumBands-1)
		db := 20.0 * math.Log10(peak*tilt+1e-7)
		// Map [-68 dB, -4 dB] to [0, 1].
		level := (db + 68.0) / 64.0
		if level < 0 {
			level = 0
		} else if level > 1 {
			level = 1
		}
		out[band] = float32(math.Pow(level, 0.88))
	}
	return out
}

func fftInPlace(buf *[SpectrumWindow]complex128) {
	const n = SpectrumWindow
	const logN = 9
	for i := 0; i < n; i++ {
		j := int(bits.Reverse32(uint32(i)) >> (32 - logN))
		if i < j {
			buf[i], buf[j] = buf[j], buf[i]
		}
	}
	for size := 2; size <= n; size <<= 1 {
		half := size >> 1
		angle := -2.0 * math.Pi / float64(size)
		wStep := complex(math.Cos(angle), math.Sin(angle))
		for start := 0; start < n; start += size {
			w := complex(1, 0)
			for k := 0; k < half; k++ {
				u := buf[start+k]
				t := w * buf[start+k+half]
				buf[start+k] = u + t
				buf[start+k+half] = u - t
				w *= wStep
			}
		}
	}
}
