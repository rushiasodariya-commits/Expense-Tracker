import { ShoppingCart, Utensils, Car, Home, Heart, Zap, Music, Briefcase, Coffee, Plane, Gift, BookOpen, Smartphone, Gamepad2, Dumbbell, ShoppingBag, Fuel, Train, Wifi, Film, Stethoscope, GraduationCap, PiggyBank, Sparkles, Baby, PawPrint, Shirt, Bus, Laptop, Monitor, Camera, Palette, Sprout, Scissors, Wrench, Hammer, TreePine, Umbrella, Ticket, Tv, Pill, Flame, Droplet, Lightbulb, CreditCard, Landmark, Coins, Wallet } from 'lucide-react';
import { CircleHelp, Plug, Circle, CarFront, Ellipsis, type LucideIcon } from 'lucide-react';

export const CATEGORY_ICONS: { name: string; Icon: LucideIcon }[] = [
  { name: 'ShoppingCart', Icon: ShoppingCart },
  { name: 'Utensils',     Icon: Utensils },
  { name: 'Car',          Icon: Car },
  { name: 'Home',         Icon: Home },
  { name: 'Heart',        Icon: Heart },
  { name: 'Zap',          Icon: Zap },
  { name: 'Music',        Icon: Music },
  { name: 'Briefcase',    Icon: Briefcase },
  { name: 'Coffee',       Icon: Coffee },
  { name: 'Plane',        Icon: Plane },
  { name: 'Gift',         Icon: Gift },
  { name: 'BookOpen',     Icon: BookOpen },
  { name: 'Smartphone',   Icon: Smartphone },
  { name: 'Gamepad2',     Icon: Gamepad2 },
  { name: 'Dumbbell',     Icon: Dumbbell },
  { name: 'ShoppingBag',  Icon: ShoppingBag },
  { name: 'Fuel',         Icon: Fuel },
  { name: 'Train',        Icon: Train },
  { name: 'Wifi',         Icon: Wifi },
  { name: 'Film',         Icon: Film },
  { name: 'Stethoscope',  Icon: Stethoscope },
  { name: 'GraduationCap',Icon: GraduationCap },
  { name: 'PiggyBank',    Icon: PiggyBank },
  { name: 'Sparkles',     Icon: Sparkles },
  { name: 'Baby',         Icon: Baby },
  { name: 'PawPrint',     Icon: PawPrint },
  { name: 'Shirt',        Icon: Shirt },
  { name: 'Bus',          Icon: Bus },
  { name: 'Laptop',       Icon: Laptop },
  { name: 'Monitor',      Icon: Monitor },
  { name: 'Camera',       Icon: Camera },
  { name: 'Palette',      Icon: Palette },
  { name: 'Sprout',       Icon: Sprout },
  { name: 'Scissors',     Icon: Scissors },
  { name: 'Wrench',       Icon: Wrench },
  { name: 'Hammer',       Icon: Hammer },
  { name: 'TreePine',     Icon: TreePine },
  { name: 'Umbrella',     Icon: Umbrella },
  { name: 'Ticket',       Icon: Ticket },
  { name: 'Tv',           Icon: Tv },
  { name: 'Pill',         Icon: Pill },
  { name: 'Flame',        Icon: Flame },
  { name: 'Droplet',      Icon: Droplet },
  { name: 'Lightbulb',    Icon: Lightbulb },
  { name: 'CreditCard',   Icon: CreditCard },
  { name: 'Landmark',     Icon: Landmark },
  { name: 'Coins',        Icon: Coins },
  { name: 'Wallet',       Icon: Wallet },
];

const iconKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const categoryIcons = new Map(CATEGORY_ICONS.map(({ name, Icon }) => [iconKey(name), Icon]));
for (const [name, icon] of Object.entries({ HelpCircle: CircleHelp, CircleHelp, Plug, Circle, CarFront, Ellipsis })) categoryIcons.set(iconKey(name), icon);

export const getCategoryIcon = (name: string | null | undefined) => categoryIcons.get(iconKey(name ?? ''));

export const CAT_COLORS = [
  { bg: 'rgba(196,181,253,0.15)', text: '#c4b5fd', border: 'rgba(196,181,253,0.25)' },
  { bg: 'rgba(253,164,175,0.15)', text: '#fda4af', border: 'rgba(253,164,175,0.25)' },
  { bg: 'rgba(110,231,183,0.15)', text: '#6ee7b7', border: 'rgba(110,231,183,0.25)' },
  { bg: 'rgba(186,230,253,0.15)', text: '#bae6fd', border: 'rgba(186,230,253,0.25)' },
  { bg: 'rgba(252,211,77,0.15)',  text: '#fcd34d', border: 'rgba(252,211,77,0.25)' },
  { bg: 'rgba(249,168,212,0.15)', text: '#f9a8d4', border: 'rgba(249,168,212,0.25)' },
  { bg: 'rgba(165,243,252,0.15)', text: '#a5f3fc', border: 'rgba(165,243,252,0.25)' },
  { bg: 'rgba(134,239,172,0.15)', text: '#86efac', border: 'rgba(134,239,172,0.25)' },
];
