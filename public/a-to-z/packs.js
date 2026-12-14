// A to Z category packs, shared by the server (require) and the
// pass-and-play page (<script src="packs.js">). Every list here is this
// project's own writing; the themes take their cue from how category games
// are usually played: classic City-Country-River columns, whimsical
// "things you'd find in…" prompts, seasonal sets and kid-friendly sets.
// Each category is [name, hint]; the hint may be ''.
(function (root) {
  'use strict';
  const c = list => list.map(x => (Array.isArray(x) ? x : [x, '']));
  const CLASSIC = [
['Animals','Any creature, wild or tame.'],['Things in a kitchen','Tools, appliances, foods on the shelf.'],['Countries','Any nation on Earth.'],['Fruits and vegetables',''],
['Boys’ names',''],['Girls’ names',''],['Things that are cold',''],['Sports and games',''],
['Jobs and occupations',''],['Things you wear','Clothes, shoes, accessories.'],['Cities',''],['Things at the beach',''],
['Musical instruments',''],['Movie titles',''],['Song titles',''],['Famous people','Real people, living or not.'],
['Cartoon characters',''],['Things with wheels',''],['Things that fly',''],['Things in a classroom',''],
['Breakfast foods',''],['Desserts and sweets',''],['Drinks',''],['Body parts',''],
['Colors and shades',''],['Things in a garden',''],['Things that are round',''],['Things in a toolbox',''],
['Words that describe people',''],['Verbs you do outside','Action words: hike, jump…'],['Things in a bathroom',''],['TV shows',''],
['Fictional characters','From books, films or games.'],['Rivers, lakes and seas',''],['Things with buttons',''],['Insects and bugs',''],
['Birds',''],['Sea creatures',''],['Things you find in space',''],['Pizza toppings',''],
['Things at a party',''],['Things made of wood',''],['School subjects',''],['Weather words',''],
['Things that smell',''],['Things in a bedroom',''],['Brand names',''],['Things that are sticky',''],
['Hobbies',''],['Things you can open',''],['Vehicles',''],['Things in a hospital',''],
['Things that are loud',''],['Dog breeds',''],['Ways to say hello','Any language.'],['Things at the zoo','']
];

  const PACKS = [
  { id: 'classic', name: 'Classic', blurb: 'The everyday mix: animals, foods, places, jobs.', cats: CLASSIC },

  { id: 'world', name: 'Around the world', blurb: 'Geography in the spirit of City, Country, River.', cats: c([
    'Capital cities', 'Countries', 'Rivers', 'Mountains and volcanoes', 'Islands',
    ['Languages', 'Spoken anywhere, any time.'], 'US states and Canadian provinces', 'Famous landmarks',
    'Dishes from another country', 'Currencies', 'Deserts, seas and oceans', 'Airlines and airports',
    'Places you’d go on honeymoon', 'Things in a travel bag', 'Cities with a sports team',
    'National animals and symbols', 'Souvenirs', 'Things at an airport', 'Ways to travel',
    'Places in Europe', 'Places in Asia', 'Places in Africa', 'Places in the Americas',
    'Famous streets and squares', 'Things you see on a road trip', 'Words in another language',
    'Hotels, chains and places to stay', 'Things on a world map', 'Weather around the world', 'Festivals around the world',
  ]) },

  { id: 'silly', name: 'Silly', blurb: 'Whimsical prompts: excuses, wizards and bad ideas.', cats: c([
    'Excuses for being late', 'Things you’d find in a wizard’s pocket', 'Bad names for a pet',
    'Things you shouldn’t say at a wedding', 'Things that are secretly evil', 'Reasons to cancel plans',
    'Terrible superpowers', 'Things a pirate would say', 'Things you’d hide from your parents',
    'Bad ice cream flavours', 'Things you yell on a rollercoaster', 'Things a cat is thinking',
    'Worst things to step on barefoot', 'Things that would ruin a picnic', 'Things you’d take to a desert island',
    'Bad things to bring to a job interview', 'Names for a rock band', 'Things a robot would say',
    'Things that make you sneeze', 'Things you’d find under the sofa', 'Weird things to collect',
    'Things you’d say to a ghost', 'Reasons to be awake at 3 a.m.', 'Things that wobble',
    'Bad advice', 'Rejected crayon colours', 'Things a dragon hoards', 'Things that go “boing”',
    'Odd things to find in a fridge', 'Last words of a cartoon villain',
  ]) },

  { id: 'food', name: 'Food & drink', blurb: 'From breakfast to dessert, with a few cocktails.', cats: c([
    'Fruits', 'Vegetables', 'Cheeses', 'Breakfast foods', 'Desserts', 'Sandwich fillings',
    'Pizza toppings', 'Snacks and crisps', 'Spices and herbs', 'Things you bake', 'Things you grill',
    'Soups and stews', 'Pasta shapes and dishes', 'Breads', 'Drinks with no alcohol',
    'Cocktails and mixed drinks', 'Candy and chocolate bars', 'Kitchen gadgets', 'Restaurant chains',
    'Things on a menu', 'Foods that are green', 'Foods that are crunchy', 'Foods eaten with your hands',
    'Picnic foods', 'Things you put on toast', 'Street food', 'Ice cream flavours', 'Foods with a sauce',
    'Things in a lunchbox', 'Holiday dinner foods',
  ]) },

  { id: 'pop', name: 'Pop culture', blurb: 'Films, songs, TV, games and the people in them.', cats: c([
    'Movie titles', 'Song titles', 'TV shows', 'Video games', 'Bands and musicians', 'Actors and actresses',
    'Cartoon characters', 'Superheroes and villains', 'Book titles', 'Board and card games',
    'Famous duos', 'Movie quotes', ['Characters with a sidekick', 'Name either one.'], 'Animated films',
    'Reality TV and game shows', 'Apps and websites', 'Famous athletes', 'Comedians', 'Fictional places',
    'Things in a music video', 'Dance moves', 'Theme songs', 'Famous horses, dogs and cats',
    'Award shows and awards', 'Things at a concert', 'Toys from childhood', 'Famous magicians and wizards',
    'Musicals', 'Podcasts and radio shows', 'Characters who wear a hat',
  ]) },

  { id: 'nature', name: 'Nature & science', blurb: 'Creatures, plants, planets and lab coats.', cats: c([
    'Mammals', 'Birds', 'Fish and sea creatures', 'Insects and spiders', 'Reptiles and amphibians',
    'Dog breeds', 'Flowers', 'Trees', 'Things in space', 'Chemical elements', 'Rocks, gems and minerals',
    'Weather', 'Natural disasters', 'Parts of the body', 'Things under a microscope', 'Famous scientists',
    'Inventions', 'Units of measurement', 'Things in a lab', 'Dinosaurs and prehistoric animals',
    'Things that grow', 'Things in a forest', 'Things in the ocean', 'Animals that live in groups',
    'Nocturnal animals', 'Things that glow', 'Things with wings', 'Diseases and medicines',
    'Sources of energy', 'Things that are magnetic',
  ]) },

  { id: 'kids', name: 'Kids', blurb: 'Simple and friendly for younger players.', cats: c([
    'Animals', 'Colours', 'Toys', 'Sweets and treats', 'Things at school', 'Things at the park',
    'Things in your bedroom', 'Fruits', 'Things that are round', 'Things that are soft',
    'Things at the beach', 'Farm animals', 'Things with wheels', 'Things you wear', 'Cartoon characters',
    'Things in the bath', 'Things that are yellow', 'Things that fly', 'Zoo animals', 'Things at a birthday party',
    'Things that make noise', 'Things in a kitchen', 'Bugs', 'Things in the sky', 'Words that rhyme with “cat”',
    'Things in a garden', 'Fairy tale characters', 'Things you can ride', 'Breakfast foods', 'Things that are cold',
  ]) },

  { id: 'seasons', name: 'Holidays & seasons', blurb: 'Winter treats, summer days, spooky nights.', cats: c([
    'Gift ideas', 'Christmas and winter songs', 'Things on a Christmas tree', 'Halloween costumes',
    'Spooky things', 'Things at a summer barbecue', 'Things you do in the snow', 'Things at a New Year party',
    'Valentine’s gifts', 'Romantic films', 'First date spots', 'Compliments', 'Things in an Easter basket',
    'Things in spring', 'Things in autumn', 'Things you pack for a holiday', 'Things at a fair or carnival',
    'Party games', 'Things you celebrate', 'Desserts for a holiday', 'Things at a wedding',
    'Things that sparkle', 'Things you wrap', 'Things in a stocking', 'Things you wear in winter',
    'Things you do on a day off', 'Summer sports', 'Things at a campsite', 'Fireworks and light shows',
    'Things that are red and green',
  ]) },

  { id: 'everyday', name: 'Everyday life', blurb: 'Home, work and the little things in between.', cats: c([
    'Things in a junk drawer', 'Things in a handbag or backpack', 'Household chores', 'Things in an office',
    'Things at a supermarket', 'Things you plug in', 'Things you lose', 'Things you can fold',
    'Things you charge', 'Things in a car', 'Things that need batteries', 'Ways to relax',
    'Reasons to call someone', 'Things you sign', 'Things in a first-aid kit', 'Things you recycle',
    'Things in a medicine cabinet', 'Things with a lid', 'Things you can borrow', 'Things in a hotel room',
    'Things you water', 'Morning routines', 'Things that are sticky', 'Things that ring or beep',
    'Things you queue for', 'Jobs and occupations', 'Shops on a high street', 'Things you can measure',
    'Things you can open', 'Things that come in pairs',
  ]) },

  { id: 'sports', name: 'Sports & games', blurb: 'Teams, kit and things you play.', cats: c([
    'Sports', 'Olympic events', 'Sports teams', 'Sports equipment', 'Things in a gym', 'Things on a football pitch',
    'Martial arts', 'Water sports', 'Winter sports', 'Things you throw', 'Things you kick', 'Things you can race',
    'Sports terms', 'Famous stadiums', 'Board games', 'Card games', 'Playground games', 'Video game characters',
    'Things at a bowling alley', 'Things in a casino', 'Chess and puzzle words', 'Fitness exercises',
    'Things a coach says', 'Ways to win', 'Ball games', 'Things with a net', 'Things in a sports bag',
    'Mascots', 'Sports with a racket or bat', 'Things that are timed',
  ]) },
];

  if (typeof module !== 'undefined' && module.exports) module.exports = PACKS;
  else root.AZ_PACKS = PACKS;
})(this);
