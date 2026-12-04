export const categoryNames = {
  dining: ['Food', 'Dining', 'Food and Dining', 'Restaurants', 'Eating Out'],
  snacks: ['Snacks', 'Coffee', 'Café', 'Food', 'Dining'],
  groceries: ['Grocery', 'Groceries', 'Supermarket'],
  travel: ['Travel', 'Transport', 'Transportation', 'Commute'],
  fuel: ['Fuel', 'Petrol', 'Travel', 'Transport'],
  shopping: ['Shopping', 'Clothing', 'Retail'],
  entertainment: ['Fun', 'Entertainment', 'Movies', 'Subscriptions'],
  education: ['College', 'Education', 'School'],
  health: ['Health', 'Healthcare', 'Medical', 'Pharmacy'],
  utilities: ['Utilities', 'Bills', 'Household Bills'],
} as const;

type MerchantCategory = keyof typeof categoryNames;

interface MerchantEntry {
  name: string;
  category?: MerchantCategory;
  aliases: readonly string[];
  intermediary?: boolean;
}

// Category-less entries represent merchants with several plausible purposes.
export const statementMerchants: readonly MerchantEntry[] = [
  { name: 'Zomato', category: 'dining', aliases: ['Zomato', 'Zomato Online', 'Eternal Zomato', 'Zomato Media Private', 'Zomato Media Pvt', 'Zomato Media'] },
  { name: 'Swiggy', aliases: ['Swiggy', 'Bundl Technologies'] },
  { name: 'Swiggy Instamart', category: 'groceries', aliases: ['Swiggy Instamart', 'Instamart'] },
  { name: 'Swiggy Food', category: 'dining', aliases: ['Swiggy Food', 'Swiggy Food Delivery'] },
  { name: 'Swiggy Dineout', category: 'dining', aliases: ['Swiggy Dineout', 'Dineout'] },
  { name: 'Domino’s', category: 'dining', aliases: ['Domino’s', 'Domino Pizza', 'Dominos', 'Dominos Pizza'] },
  { name: 'McDonald’s', category: 'dining', aliases: ['McDonald’s', 'Mcdonalds', 'Mc Donalds'] },
  { name: 'KFC', category: 'dining', aliases: ['KFC', 'Kentucky Fried Chicken'] },
  { name: 'Starbucks', category: 'snacks', aliases: ['Starbucks', 'Tata Starbucks'] },
  { name: 'Café Coffee Day', category: 'snacks', aliases: ['Coffee Day', 'Cafe Coffee Day'] },
  { name: 'Blinkit', category: 'groceries', aliases: ['Blinkit', 'Grofers'] },
  { name: 'Zepto', category: 'groceries', aliases: ['Zepto', 'Zepto Marketplace'] },
  { name: 'BigBasket', category: 'groceries', aliases: ['BigBasket', 'Big Basket', 'BB Daily', 'BBDaily'] },
  { name: 'DMart', category: 'groceries', aliases: ['DMart', 'D Mart', 'Avenue Supermarts'] },
  { name: 'Reliance Fresh', category: 'groceries', aliases: ['Reliance Fresh', 'Reliance Smart Bazaar'] },
  { name: 'Uber', category: 'travel', aliases: ['Uber', 'Uber India'] },
  { name: 'Ola Cabs', category: 'travel', aliases: ['Ola Cabs', 'Ola Ride', 'ANI Technologies'] },
  { name: 'Rapido', category: 'travel', aliases: ['Rapido', 'Roppen Transportation'] },
  { name: 'IRCTC', category: 'travel', aliases: ['IRCTC', 'IRCTC Rail Connect'] },
  { name: 'RedBus', category: 'travel', aliases: ['RedBus', 'Red Bus'] },
  { name: 'MakeMyTrip', category: 'travel', aliases: ['MakeMyTrip', 'Make My Trip'] },
  { name: 'IndiGo', category: 'travel', aliases: ['Indigo Airlines', 'Interglobe Aviation', 'Indigo Flights'] },
  { name: 'IndianOil', category: 'fuel', aliases: ['IndianOil', 'Indian Oil', 'IOCL'] },
  { name: 'Bharat Petroleum', category: 'fuel', aliases: ['Bharat Petroleum', 'BPCL'] },
  { name: 'Hindustan Petroleum', category: 'fuel', aliases: ['Hindustan Petroleum', 'HPCL'] },
  { name: 'Amazon', aliases: ['Amazon', 'Amazon Seller Services', 'Amazon India'] },
  { name: 'Amazon Prime Video', category: 'entertainment', aliases: ['Amazon Prime Video', 'Prime Video'] },
  { name: 'Amazon Pay', intermediary: true, aliases: ['Amazon Pay'] },
  { name: 'Flipkart', aliases: ['Flipkart', 'Flipkart Internet'] },
  { name: 'Meesho', aliases: ['Meesho'] },
  { name: 'Myntra', category: 'shopping', aliases: ['Myntra', 'Myntra Designs'] },
  { name: 'AJIO', category: 'shopping', aliases: ['AJIO'] },
  { name: 'Nykaa', category: 'shopping', aliases: ['Nykaa', 'FSN E Commerce'] },
  { name: 'BookMyShow', category: 'entertainment', aliases: ['BookMyShow', 'Book My Show', 'Bigtree Entertainment'] },
  { name: 'PVR INOX', category: 'entertainment', aliases: ['PVR INOX', 'PVR Cinemas', 'INOX Movies'] },
  { name: 'Netflix', category: 'entertainment', aliases: ['Netflix', 'Netflix India'] },
  { name: 'Spotify', category: 'entertainment', aliases: ['Spotify', 'Spotify India'] },
  { name: 'JioHotstar', category: 'entertainment', aliases: ['JioHotstar', 'Jio Hotstar', 'Disney Hotstar'] },
  { name: 'Apollo Pharmacy', category: 'health', aliases: ['Apollo Pharmacy', 'Apollo 247', 'Apollo 24 7'] },
  { name: 'Tata 1mg', category: 'health', aliases: ['Tata 1mg', '1mg', 'Tata One Mg'] },
  { name: 'PharmEasy', category: 'health', aliases: ['PharmEasy', 'Pharm Easy'] },
  { name: 'Netmeds', category: 'health', aliases: ['Netmeds', 'Net Meds'] },
  { name: 'Airtel', category: 'utilities', aliases: ['Airtel', 'Bharti Airtel'] },
  { name: 'Jio', category: 'utilities', aliases: ['Reliance Jio', 'Jio Infocomm', 'Jio Recharge'] },
  { name: 'BSNL', category: 'utilities', aliases: ['BSNL', 'Bharat Sanchar Nigam'] },
  { name: 'Coursera', category: 'education', aliases: ['Coursera'] },
  { name: 'Udemy', category: 'education', aliases: ['Udemy'] },
  { name: 'Pizza Hut', category: 'dining', aliases: ['Pizza Hut', 'Pizzahut'] },
  { name: 'Haldiram’s', category: 'dining', aliases: ['Haldirams', 'Haldiram Foods'] },
  { name: 'Burger King', category: 'dining', aliases: ['Burger King', 'Restaurant Brands Asia'] },
  { name: 'Sony LIV', category: 'entertainment', aliases: ['Sony LIV', 'SonyLIV'] },
  { name: 'ZEE5', category: 'entertainment', aliases: ['ZEE5', 'Zee 5'] },
  { name: 'Paytm', intermediary: true, aliases: ['Paytm', 'Paytm Payments', 'One97 Communications'] },
  { name: 'PhonePe', intermediary: true, aliases: ['PhonePe', 'Phone Pe'] },
  { name: 'Google Pay', intermediary: true, aliases: ['Google Pay', 'GPay', 'G Pay'] },
  { name: 'Razorpay', intermediary: true, aliases: ['Razorpay', 'Razor Pay'] },
  { name: 'Cashfree', intermediary: true, aliases: ['Cashfree', 'Cash Free'] },
  { name: 'PayU', intermediary: true, aliases: ['PayU', 'Pay U', 'PayU Money'] },
  { name: 'BillDesk', intermediary: true, aliases: ['BillDesk', 'Bill Desk'] },
];

export const transactionDescriptions: readonly [MerchantCategory, RegExp][] = [
  ['dining', /\b(?:food delivery|restaurant bill|dine in|dining bill)\b/],
  ['groceries', /\b(?:grocery order|grocery store|supermarket purchase|groceries)\b/],
  ['travel', /\b(?:train ticket|rail ticket|bus ticket|flight ticket|cab fare|metro recharge|auto fare)\b/],
  ['fuel', /\b(?:petrol pump|diesel fuel|fuel station)\b/],
  ['shopping', /\b(?:clothing order|apparel order|shoe order)\b/],
  ['entertainment', /\b(?:movie tickets?|cinema tickets?|film tickets?)\b/],
  ['education', /\b(?:tuition fees?|college fees?|school fees?|exam fees?)\b/],
  ['health', /\b(?:pharmacy purchase|medical bill|hospital bill|doctor consultation)\b/],
  ['utilities', /\b(?:electricity bill|water bill|gas bill|mobile recharge|broadband bill)\b/],
];

// Strong trades belong to the named payee segment. Generic legal and business terms do not establish a purpose.
export const merchantTrades: readonly [MerchantCategory, RegExp][] = [
  ['dining', /\b(?:food(?:s|works| management)?|cafe|restaurant|canteen|bakery|pancakes?)\b/],
  ['education', /\b(?:stationery|book\s?store|printing|booksellers)\b/],
  ['health', /\b(?:pharmacy|chemist|diagnostic lab|medical store)\b/],
  ['groceries', /\b(?:supermarket|grocery|groceries|provision store)\b/],
  ['travel', /\b(?:taxi|cabs|bus transport|passenger transport)\b/],
  ['utilities', /\b(?:telecom|broadband|internet service provider)\b/],
  ['entertainment', /\b(?:cinemas?|streaming subscription)\b/],
];
