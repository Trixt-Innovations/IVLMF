import {
  Activity,
  ArrowRight,
  Cpu,
  Database,
  ImageIcon,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

interface AboutImageProps {
  title: string;
  caption: string;
  src: string;
  aspectClass?: string;
}

function AboutImage({
  title,
  caption,
  src,
  aspectClass = 'aspect-[16/10]',
}: AboutImageProps) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <figure className="overflow-hidden rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm">
      <div className={`w-full overflow-hidden bg-zinc-100 dark:bg-zinc-950 ${aspectClass}`}>
        {!imgFailed ? (
          <img
            src={src}
            alt={title}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="h-full w-full flex flex-col items-center justify-center gap-2 p-6 text-center text-zinc-500">
            <ImageIcon className="h-6 w-6 text-[#DC3545]" aria-hidden="true" />
            <p className="text-xs font-medium">{title}</p>
          </div>
        )}
      </div>
      <figcaption className="px-4 py-3 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
        <span className="font-medium text-zinc-900 dark:text-zinc-100">{title}</span> — {caption}
      </figcaption>
    </figure>
  );
}

const WORKFLOW_STEPS = [
  {
    step: '01',
    title: 'Digital Valve Passport',
    description:
      'Every pressure relief valve gets a unique IVLMF identifier and scannable QR passport capturing manufacturer, type/style, inlet/outlet & orifice dimensions, set pressure, tag location, and longitudinal visit history.',
    icon: QrCode,
  },
  {
    step: '02',
    title: 'Workshop Bench Testing',
    description:
      'Technicians record as-found and as-left pop pressures, reseat pressure, lift heights, and physical failure flags (failed to lift, unstable pop, seized height) directly from a rugged tablet.',
    icon: Wrench,
  },
  {
    step: '03',
    title: 'Physics-Informed Edge AI',
    description:
      'Running locally on an NVIDIA Jetson Orin Nano, an ensemble of ONNX & scikit-learn models plus deterministic valve-physics guardrails computes health index, condition grade, failure risk, and anomaly alerts.',
    icon: Cpu,
  },
  {
    step: '04',
    title: 'Data-Mule Cloud Sync',
    description:
      'Built for zero-internet workshops: the tablet PWA pulls unsynced passport deltas from the Jetson over local Wi-Fi, uploads them to the cloud PostgreSQL database when online, and returns sync receipts.',
    icon: RefreshCw,
  },
];

const AI_MODELS = [
  {
    name: 'Nano Health MLP (ONNX Runtime)',
    role: 'Continuous 0–100 valve health index optimized for low-latency Jetson inference.',
  },
  {
    name: 'Condition Classifier (Model B)',
    role: 'Categorizes bench tests into OK, SERVICE_OR_DRIFT, or FAILED workshop dispositions.',
  },
  {
    name: 'Health Regressor (Model C)',
    role: 'Cross-checks the neural health score with gradient-boosted tabular features.',
  },
  {
    name: 'Next-Visit Failure Risk (Model D)',
    role: 'Estimates probability of failure on the upcoming maintenance cycle.',
  },
  {
    name: 'Isolation Forest + Physics Guardrails',
    role: 'Flags out-of-distribution readings, blowdown/reseat violations, and physical anomalies.',
  },
];

export function AboutPage() {
  return (
    <div className="max-w-5xl w-full mx-auto px-6 md:px-10 py-10 space-y-12">
      {/* Hero Section */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-6 space-y-5">
          <div className="inline-flex items-center gap-2 rounded-full border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/40 px-3 py-1 text-xs font-medium text-[#DC3545]">
            <span>Edge AI · Offline-First Workshop Platform</span>
          </div>

          <div className="space-y-3">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50 leading-tight">
              About{' '}
              <span className="font-display text-[#DC3545] tracking-tight">IVLMF</span>
            </h1>
            <p className="text-sm sm:text-base text-zinc-600 dark:text-zinc-300 leading-relaxed">
              The <strong>Intelligent Valve Lifecycle Management Framework (IVLMF)</strong> is an
              offline-first quality control, digital passport, and predictive diagnostics platform
              for industrial pressure relief valves (PRVs).
            </p>
            <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
              Designed for real workshop environments where internet connectivity is unreliable or
              restricted, IVLMF pairs a local <strong>NVIDIA Jetson Orin Nano</strong> edge server
              with an installable <strong>Tablet PWA</strong> so engineers can scan QR tags, log
              bench tests, get instant physics-informed AI diagnostics, and sync seamlessly to the
              cloud whenever connectivity returns.
            </p>
          </div>

          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              to="/passports"
              className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium bg-[#DC3545] text-white hover:bg-[#c82333] shadow-xs transition-colors"
            >
              Browse Passports
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Link
              to="/bench-tests"
              className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-700 bg-white/80 dark:bg-zinc-900/80 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              Try Test Preview
            </Link>
          </div>
        </div>

        <div className="lg:col-span-6">
          <AboutImage
            title="IVLMF Workshop Overview"
            caption="Pressure relief valve inspection bench running alongside the IVLMF tablet companion and Jetson edge unit."
            src="/images/about-hero.jpg"
            aspectClass="aspect-[16/10]"
          />
        </div>
      </section>

      {/* End-to-End Lifecycle Workflow */}
      <section className="space-y-5">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            How It Works
          </h2>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Four tightly connected stages cover the entire pressure relief valve maintenance cycle.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          {WORKFLOW_STEPS.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.step}
                className="ivlmf-contain-card rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div className="h-10 w-10 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-100 dark:border-red-900/50 flex items-center justify-center text-[#DC3545]">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <span className="font-mono text-xs font-semibold text-zinc-400 dark:text-zinc-500">
                    STEP {item.step}
                  </span>
                </div>
                <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {item.title}
                </h3>
                <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {item.description}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Edge-to-Cloud Architecture */}
      <section className="ivlmf-deferred-section grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-6">
          <AboutImage
            title="Edge-to-Cloud System Architecture"
            caption="Diagram showing the Tablet PWA (IndexedDB), Jetson Orin Nano (FastAPI + Local PostgreSQL + ONNX/Sklearn), and Cloud Sync PostgreSQL."
            src="/images/architecture-diagram.jpg"
            aspectClass="aspect-[4/3]"
          />
        </div>

        <div className="lg:col-span-6 space-y-4">
          <div className="space-y-1">
            <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              Offline-First Edge Architecture
            </h2>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Zero cloud dependency on the shop floor, with full fleet traceability in the cloud.
            </p>
          </div>

          <div className="space-y-3">
            <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-4 flex gap-3.5">
              <Cpu className="h-5 w-5 text-[#DC3545] flex-shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Jetson Orin Nano Edge Node
                </h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  Hosts the FastAPI backend, local PostgreSQL database, and pre-warmed ONNX +
                  scikit-learn models behind a local Caddy HTTPS proxy (with optional offline Wi-Fi
                  hotspot).
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-4 flex gap-3.5">
              <Smartphone
                className="h-5 w-5 text-[#DC3545] flex-shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Tablet PWA &amp; Data-Mule Courier
                </h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  React + Vite Progressive Web App with Dexie IndexedDB storage. Caches valve
                  passports for offline lookup and carries delta sync bundles between the air-gapped
                  Jetson and the internet.
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 p-4 flex gap-3.5">
              <Database
                className="h-5 w-5 text-[#DC3545] flex-shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Central Cloud PostgreSQL
                </h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  Aggregates synced passports, bench test records, digital twin states, and audit
                  logs across multiple workshops for long-term reliability analysis and model
                  retraining.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Physics-Informed AI Engine */}
      <section className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 md:p-8 space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-7 space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#DC3545]">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>Physics-Informed Diagnostics</span>
            </div>
            <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              Hybrid Edge AI + Deterministic Valve Physics
            </h2>
            <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
              Pure black-box models can be fooled by out-of-range sensor typos or rare mechanical
              seizures. IVLMF combines five trained ML models with a deterministic physics
              plausibility engine that validates set-pressure tolerance, pop repeatability, reseat
              blowdown ratios, and physical failure flags in real time.
            </p>

            <ul className="space-y-2.5 pt-1">
              {AI_MODELS.map((model) => (
                <li key={model.name} className="flex items-start gap-2.5 text-sm">
                  <Activity
                    className="h-4 w-4 text-[#DC3545] flex-shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      {model.name}:
                    </span>{' '}
                    <span className="text-zinc-600 dark:text-zinc-400">{model.role}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-5">
            <AboutImage
              title="AI Diagnostics & Plausibility Panel"
              caption="Example view of live health score, condition classification, failure risk, and physics guardrail feedback."
              src="/images/ai-diagnostics-preview.png"
              aspectClass="aspect-[4/3]"
            />
          </div>
        </div>
      </section>

      {/* Workshop & Hardware Gallery */}
      <section className="ivlmf-deferred-section space-y-5">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Hardware &amp; Field Setup
          </h2>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Shop-floor edge hardware, pressure relief valve calibration rig, and tablet QR workflow.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <AboutImage
            title="Jetson Orin Nano Edge Unit"
            caption="Compact shop-floor compute unit running local PostgreSQL, FastAPI, and ONNX Runtime."
            src="/images/jetson-edge.png"
            aspectClass="aspect-[4/3]"
          />
          <AboutImage
            title="Pressure Relief Valve Test Bench"
            caption="Calibration rig measuring 1st/2nd pop pressures, reseat pressure, and lift heights."
            src="/images/test-bench.jpg"
            aspectClass="aspect-[4/3]"
          />
          <AboutImage
            title="QR Passport & Tablet Workflow"
            caption="Scanning valve passport QR labels to log tests and sync bundles across workshops."
            src="/images/qr-inspection.png"
            aspectClass="aspect-[4/3]"
          />
        </div>
      </section>

      {/* Footer Quick Links */}
      <section className="ivlmf-deferred-section rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/60 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Ready to inspect or sync valves?
          </h2>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">
            Jump straight into your workshop dashboard or manage offline Cloud Sync bundles.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <Link
            to="/dashboard"
            className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium bg-[#DC3545] text-white hover:bg-[#c82333] shadow-xs transition-colors"
          >
            Open Dashboard
          </Link>
          <Link
            to="/sync"
            className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-700 bg-white/80 dark:bg-zinc-900/80 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            Cloud Sync
          </Link>
        </div>
      </section>
    </div>
  );
}
