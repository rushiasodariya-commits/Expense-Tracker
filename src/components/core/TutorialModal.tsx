import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Sparkles, ScanLine, Wallet, BarChart3, ChevronRight, Check, Home, PieChart, DatabaseBackup } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';

const SLIDES = [
  {
    icon: Sparkles,
    title: 'Welcome to Expense Tracker',
    desc: 'The privacy-first, offline-ready expense tracker. Let’s take a quick tour.',
    color: 'text-p-primary',
    bg: 'bg-p-primary-dim',
  },
  {
    icon: Home,
    title: 'Dashboard Overview',
    desc: 'See your balance, budget, and recent transactions. Tap the balance for account details.',
    color: 'text-p-mint',
    bg: 'bg-p-mint-dim',
  },
  {
    icon: ScanLine,
    title: 'Smart Receipt Scanner',
    desc: 'Tap + for Quick Entry. Use Advanced to scan a receipt, split a payment, or log a transfer.',
    color: 'text-p-primary',
    bg: 'bg-p-primary-dim',
  },
  {
    icon: BarChart3,
    title: 'Budgets & Insights',
    desc: 'Set category budgets to keep your spending in check and see insights directly on your dashboard.',
    color: 'text-p-rose',
    bg: 'bg-p-rose-dim',
  },
  {
    icon: Wallet,
    title: 'Multiple Accounts',
    desc: 'Create as many accounts as you need (Cash, Bank, Cards) and transfer money between them.',
    color: 'text-p-mint',
    bg: 'bg-p-mint-dim',
  },
  {
    icon: PieChart,
    title: 'Analytics & Charts',
    desc: 'Deep dive into your habits with interactive charts. See where every cent goes over time.',
    color: 'text-p-primary',
    bg: 'bg-p-primary-dim',
  },
  {
    icon: DatabaseBackup,
    title: 'Settings & Sync',
    desc: 'Monitor your real-time sync status from the overview. Switch currencies, tweak themes, and backup data offline.',
    color: 'text-p-rose',
    bg: 'bg-p-rose-dim',
  }
];

export default function TutorialModal() {
  const { hasSeenTutorial, setHasSeenTutorial } = useUIStore();
  if (hasSeenTutorial) return null;
  return <TutorialSlides finish={() => setHasSeenTutorial(true)} />;
}

function TutorialSlides({ finish }: { finish: () => void }) {
  const [slideIdx, setSlideIdx] = useState(0);

  const handleNext = () => {
    if (slideIdx < SLIDES.length - 1) {
      setSlideIdx(slideIdx + 1);
    } else {
      finish();
    }
  };

  const handleSkip = () => {
    finish();
  };

  const currentSlide = SLIDES[slideIdx];
  const Icon = currentSlide.icon;

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) finish(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-md animate-in fade-in duration-500" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[100] w-[90vw] max-w-sm rounded-3xl bg-p-surface border border-p-outline p-6 shadow-2xl animate-in zoom-in-95 duration-500">
          <Dialog.Description className="sr-only">Learn how to use Expense Tracker.</Dialog.Description>
          
          <div className="flex flex-col items-center text-center mt-4">
            <div className={`w-16 h-16 rounded-3xl ${currentSlide.bg} ${currentSlide.color} flex items-center justify-center mb-6 transition-colors duration-500`}>
              <Icon size={32} />
            </div>
            
            <Dialog.Title className="text-xl font-bold mb-3">{currentSlide.title}</Dialog.Title>
            <p className="text-sm text-p-text-sub leading-relaxed mb-8 h-12">
              {currentSlide.desc}
            </p>
          </div>

          {/* Dots */}
          <div className="flex justify-center gap-2 mb-8">
            {SLIDES.map((_, i) => (
              <div 
                key={i} 
                className={`h-1.5 rounded-full transition-all duration-300 ${i === slideIdx ? 'w-6 bg-p-primary' : 'w-1.5 bg-p-outline'}`}
              />
            ))}
          </div>

          <div className="flex flex-col gap-3">
            <button 
              onClick={handleNext}
              className="w-full flex items-center justify-center gap-2 py-3.5 rounded-2xl bg-p-primary text-[#1e1040] font-bold active:scale-[0.98] transition-all"
            >
              {slideIdx === SLIDES.length - 1 ? (
                <>Get Started <Check size={18} /></>
              ) : (
                <>Next <ChevronRight size={18} /></>
              )}
            </button>
            <button 
              onClick={handleSkip}
              className="w-full py-3 text-sm font-semibold text-p-text-sub hover:text-p-text transition-colors"
            >
              Skip
            </button>
          </div>

        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
