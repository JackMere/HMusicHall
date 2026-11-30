package audio

import (
	"math"
	"testing"
)

func sineRMS(sampleRate int, freq float64, bank *eqFilterBank) float64 {
	const total = 4096
	const settle = 2048
	var sum float64
	for i := 0; i < total; i++ {
		s := 0.25 * math.Sin(2*math.Pi*freq*float64(i)/float64(sampleRate))
		l, r := bank.Process(s, s)
		if math.IsNaN(l) || math.IsInf(l, 0) || math.IsNaN(r) || math.IsInf(r, 0) {
			return math.NaN()
		}
		if i >= settle {
			sum += l * l
		}
	}
	return math.Sqrt(sum / float64(total-settle))
}

func TestEQFilterBankFlatAndBassBoost(t *testing.T) {
	t.Parallel()
	var bank eqFilterBank
	bank.Configure(44100, EQConfig{Enabled: false, Preset: "flat"})
	l, r := bank.Process(0.42, -0.31)
	if l != 0.42 || r != -0.31 {
		t.Fatalf("disabled EQ modified sample: (%v, %v)", l, r)
	}

	bank.Configure(44100, EQConfig{
		Enabled: true,
		Preset:  "flat",
		Gains:   EQPresets()["flat"],
	})
	flatLow := sineRMS(44100, 62, &bank)
	flatHigh := sineRMS(44100, 8000, &bank)
	if math.IsNaN(flatLow) || math.Abs(flatLow-flatHigh) > 0.01 {
		t.Fatalf("flat EQ mismatch: low=%v high=%v", flatLow, flatHigh)
	}

	var boosted eqFilterBank
	boosted.Configure(44100, EQConfig{
		Enabled: true,
		Preset:  "bass",
		Gains:   [EQBandCount]float64{12, 12, 6, 0, 0, 0, 0, 0, -6, -6},
	})
	boostLow := sineRMS(44100, 62, &boosted)
	boostHigh := sineRMS(44100, 8000, &boosted)
	if math.IsNaN(boostLow) || math.IsNaN(boostHigh) {
		t.Fatal("extreme gains produced NaN")
	}
	if boostLow <= flatLow*2.0 {
		t.Fatalf("expected 62Hz boost > 2x flat, got boostLow=%v flatLow=%v", boostLow, flatLow)
	}
	if boostHigh >= flatHigh*0.75 {
		t.Fatalf("expected 8kHz cut, got boostHigh=%v flatHigh=%v", boostHigh, flatHigh)
	}
}

func TestComputeSpectrumPeaks(t *testing.T) {
	t.Parallel()
	const sr = 44100
	makeTone := func(freq float64) [SpectrumWindow]float64 {
		var buf [SpectrumWindow]float64
		for i := 0; i < SpectrumWindow; i++ {
			buf[i] = 0.8 * math.Sin(2*math.Pi*freq*float64(i)/sr)
		}
		return buf
	}
	peakBand := func(spec [SpectrumBands]float32) int {
		best := 0
		for i := 1; i < len(spec); i++ {
			if spec[i] > spec[best] {
				best = i
			}
		}
		return best
	}

	lowBand := peakBand(ComputeSpectrum(makeTone(100), sr))
	midBand := peakBand(ComputeSpectrum(makeTone(1000), sr))
	highBand := peakBand(ComputeSpectrum(makeTone(8000), sr))

	if !(lowBand < midBand && midBand < highBand) {
		t.Fatalf("expected monotonic peak bands for 100Hz/1kHz/8kHz, got low=%d mid=%d high=%d", lowBand, midBand, highBand)
	}
	if highBand < 22 {
		t.Fatalf("expected 8kHz peak in high bands (>=22), got %d", highBand)
	}
}
