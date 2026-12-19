// Top of the Goals card: the title and, under it, a daily Islamic reminder — a curated, vetted set of
// ~200: Quran (with surah:ayah refs), well-known authentic sayings of the
// Prophet ﷺ (with the collection named), and widely-cited sayings of the
// Companions (athar). One is shown per day, rotated deterministically, so each
// reappears only about once every 200 days.
// Curated rather than live-generated on purpose: LLMs misattribute scripture,
// and that's the one place accuracy is non-negotiable. Themes: consistency &
// effort, integrity, patience, gratitude, knowledge/growth, trust in Allah,
// and remembrance.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";

interface Reminder {
  text: string;
  source: string;
}

const REMINDERS: Reminder[] = [
  // — Quran —
  { text: "Indeed, with hardship comes ease.", source: "Quran 94:6" },
  { text: "So verily, with every hardship there is ease.", source: "Quran 94:5" },
  { text: "Did We not expand for you your breast?", source: "Quran 94:1" },
  { text: "So when you have finished, then stand up for worship.", source: "Quran 94:7" },
  { text: "And to your Lord direct your longing.", source: "Quran 94:8" },
  { text: "And that there is nothing for man except what he strives for.", source: "Quran 53:39" },
  { text: "And that his effort is going to be seen.", source: "Quran 53:40" },
  { text: "Indeed, Allah will not change the condition of a people until they change what is in themselves.", source: "Quran 13:11" },
  { text: "Verily, in the remembrance of Allah do hearts find rest.", source: "Quran 13:28" },
  { text: "So remember Me; I will remember you, and be grateful to Me.", source: "Quran 2:152" },
  { text: "Seek help through patience and prayer. Indeed, Allah is with the patient.", source: "Quran 2:153" },
  { text: "And seek help through patience and prayer.", source: "Quran 2:45" },
  { text: "And when My servants ask you concerning Me — indeed I am near.", source: "Quran 2:186" },
  { text: "Our Lord, give us good in this world and good in the Hereafter.", source: "Quran 2:201" },
  { text: "Perhaps you hate a thing and it is good for you.", source: "Quran 2:216" },
  { text: "Our Lord, pour upon us patience and plant firmly our feet.", source: "Quran 2:250" },
  { text: "Allah does not burden a soul beyond what it can bear.", source: "Quran 2:286" },
  { text: "So race to all that is good.", source: "Quran 2:148" },
  { text: "And speak to people good words.", source: "Quran 2:83" },
  { text: "And give good tidings to the patient.", source: "Quran 2:155" },
  { text: "Whatever good you put forward for yourselves, you will find it with Allah.", source: "Quran 2:110" },
  { text: "A kind word and forgiveness are better than charity followed by injury.", source: "Quran 2:263" },
  { text: "Indeed, Allah loves those who are constantly repentant and those who purify themselves.", source: "Quran 2:222" },
  { text: "And do good; indeed, Allah loves the doers of good.", source: "Quran 2:195" },
  { text: "And whoever relies upon Allah — then He is sufficient for him.", source: "Quran 65:3" },
  { text: "And whoever fears Allah — He will make for him a way out.", source: "Quran 65:2" },
  { text: "My Lord, increase me in knowledge.", source: "Quran 20:114" },
  { text: "My Lord, expand for me my breast and ease for me my task.", source: "Quran 20:25" },
  { text: "Establish prayer for My remembrance.", source: "Quran 20:14" },
  { text: "Call upon Me; I will respond to you.", source: "Quran 40:60" },
  { text: "Do not despair of the mercy of Allah; indeed, Allah forgives all sins.", source: "Quran 39:53" },
  { text: "Are those who know equal to those who do not know?", source: "Quran 39:9" },
  { text: "The patient will be given their reward without measure.", source: "Quran 39:10" },
  { text: "Whoever does righteousness, We will surely cause them to live a good life.", source: "Quran 16:97" },
  { text: "Indeed, Allah orders justice and good conduct.", source: "Quran 16:90" },
  { text: "Indeed, Allah is with those who fear Him and those who do good.", source: "Quran 16:128" },
  { text: "And He found you lost and guided you.", source: "Quran 93:7" },
  { text: "And your Lord is going to give you, and you will be satisfied.", source: "Quran 93:5" },
  { text: "Indeed, my Lord is near and responsive.", source: "Quran 11:61" },
  { text: "And be patient, for Allah does not let the reward of those who do good be lost.", source: "Quran 11:115" },
  { text: "My success is not but through Allah; upon Him I rely.", source: "Quran 11:88" },
  { text: "Indeed, my Lord is Guardian over all things.", source: "Quran 11:57" },
  { text: "Perhaps you dislike a thing and Allah places much good in it.", source: "Quran 4:19" },
  { text: "When you are greeted with a greeting, greet in return with one better.", source: "Quran 4:86" },
  { text: "Worship Allah and be good to parents.", source: "Quran 4:36" },
  { text: "And put your trust in Allah; sufficient is Allah as a Disposer of affairs.", source: "Quran 33:3" },
  { text: "O you who believe, remember Allah with much remembrance.", source: "Quran 33:41" },
  { text: "The men and women who remember Allah often — Allah has prepared for them forgiveness and a great reward.", source: "Quran 33:35" },
  { text: "Fear Allah and speak words of appropriate justice.", source: "Quran 33:70" },
  { text: "So which of the favors of your Lord would you deny?", source: "Quran 55:13" },
  { text: "Is the reward for good anything but good?", source: "Quran 55:60" },
  { text: "If you are grateful, I will surely increase you.", source: "Quran 14:7" },
  { text: "And upon Allah let the believers rely.", source: "Quran 14:11" },
  { text: "My mercy encompasses all things.", source: "Quran 7:156" },
  { text: "Indeed, the mercy of Allah is near to the doers of good.", source: "Quran 7:56" },
  { text: "Allah will raise those who believe and those given knowledge by degrees.", source: "Quran 58:11" },
  { text: "Read in the name of your Lord who created.", source: "Quran 96:1" },
  { text: "Who taught by the pen — taught man that which he knew not.", source: "Quran 96:4" },
  { text: "By time, indeed mankind is in loss.", source: "Quran 103:1" },
  { text: "Except those who believe, do righteous deeds, and advise each other to truth and patience.", source: "Quran 103:3" },
  { text: "So whoever does an atom's weight of good will see it.", source: "Quran 99:7" },
  { text: "Repel evil by that which is better, and your enemy will become a devoted friend.", source: "Quran 41:34" },
  { text: "And none is granted it except one of great fortune.", source: "Quran 41:35" },
  { text: "Indeed, good deeds do away with misdeeds.", source: "Quran 11:114" },
  { text: "And do good, as Allah has done good to you.", source: "Quran 28:77" },
  { text: "Sufficient for us is Allah, and He is the best Disposer of affairs.", source: "Quran 3:173" },
  { text: "And when you have decided, then rely upon Allah.", source: "Quran 3:159" },
  { text: "Do not weaken and do not grieve, for you will be superior if you are believers.", source: "Quran 3:139" },
  { text: "And hold firmly to the rope of Allah all together, and do not become divided.", source: "Quran 3:103" },
  { text: "Those who restrain anger and pardon people — Allah loves the doers of good.", source: "Quran 3:134" },
  { text: "Be patient, endure, remain stationed, and fear Allah.", source: "Quran 3:200" },
  { text: "Every soul will taste death.", source: "Quran 3:185" },
  { text: "Indeed, Allah does not allow the reward of the believers to be lost.", source: "Quran 3:171" },
  { text: "And those who strive for Us — We will surely guide them to Our ways.", source: "Quran 29:69" },
  { text: "And whoever strives only strives for himself.", source: "Quran 29:6" },
  { text: "Indeed, prayer restrains from immorality and wrongdoing.", source: "Quran 29:45" },
  { text: "Whoever is grateful is grateful for the benefit of himself.", source: "Quran 31:12" },
  { text: "And be patient over what befalls you.", source: "Quran 31:17" },
  { text: "And be moderate in your pace and lower your voice.", source: "Quran 31:19" },
  { text: "Be grateful to Me and to your parents.", source: "Quran 31:14" },
  { text: "Indeed, my prayer, my rites, my living and my dying are for Allah, Lord of the worlds.", source: "Quran 6:162" },
  { text: "Whoever brings a good deed will have ten times the like of it.", source: "Quran 6:160" },
  { text: "They were commanded only to worship Allah, sincere to Him in faith.", source: "Quran 98:5" },
  { text: "Indeed, the most noble of you before Allah is the most righteous.", source: "Quran 49:13" },
  { text: "Avoid much suspicion; indeed, some suspicion is sin.", source: "Quran 49:12" },
  { text: "Do not ridicule others; perhaps they are better than you.", source: "Quran 49:11" },
  { text: "And cooperate in righteousness and piety.", source: "Quran 5:2" },
  { text: "And be patient; indeed, Allah is with the patient.", source: "Quran 8:46" },
  { text: "So be patient with beautiful patience.", source: "Quran 70:5" },
  { text: "And remember the name of your Lord and devote yourself to Him wholly.", source: "Quran 73:8" },
  { text: "And He is with you wherever you are.", source: "Quran 57:4" },
  { text: "So flee to Allah.", source: "Quran 51:50" },
  { text: "And in the heaven is your provision, and whatever you are promised.", source: "Quran 51:22" },
  { text: "Whoever purifies himself does so for the benefit of his own soul.", source: "Quran 35:18" },
  { text: "Indeed, this Qur'an guides to that which is most upright.", source: "Quran 17:9" },
  { text: "And do not walk upon the earth arrogantly.", source: "Quran 17:37" },
  { text: "Your Lord has decreed that you worship none but Him, and be good to parents.", source: "Quran 17:23" },
  { text: "And lower to them the wing of humility out of mercy.", source: "Quran 17:24" },
  { text: "The servants of the Most Merciful are those who walk upon the earth humbly.", source: "Quran 25:63" },
  { text: "And when they pass by idle talk, they pass by with dignity.", source: "Quran 25:72" },
  { text: "My Lord, forgive and have mercy, for You are the best of the merciful.", source: "Quran 23:118" },
  { text: "And worship your Lord until there comes to you certainty.", source: "Quran 15:99" },
  { text: "And lower your wing to the believers.", source: "Quran 15:88" },
  { text: "And say: Work, for Allah will see your work.", source: "Quran 9:105" },
  { text: "So fear Allah as much as you are able.", source: "Quran 64:16" },
  { text: "Whoever is patient and forgives — that is of the matters requiring determination.", source: "Quran 42:43" },
  { text: "And do not despair of relief from Allah.", source: "Quran 12:87" },
  { text: "Let them pardon and overlook. Would you not love that Allah should forgive you?", source: "Quran 24:22" },
  { text: "If you support Allah, He will support you and plant your feet firmly.", source: "Quran 47:7" },
  { text: "Why do you say that which you do not do?", source: "Quran 61:2" },
  { text: "Great is hatred in the sight of Allah that you say what you do not do.", source: "Quran 61:3" },

  // — Prophet Muhammad ﷺ —
  { text: "Actions are but by intentions, and each person will have only what he intended.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "The most beloved deeds to Allah are the most consistent, even if small.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Take benefit of five before five: your health before sickness, your free time before busyness, your youth before old age, your wealth before poverty, and your life before death.", source: "Muhammad ﷺ (Al-Hakim)" },
  { text: "Whoever treads a path seeking knowledge, Allah makes easy for him a path to Paradise.", source: "Muhammad ﷺ (Muslim)" },
  { text: "The strong believer is better and more beloved to Allah than the weak believer, though in both there is good.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Strive for what benefits you, seek help from Allah, and do not feel helpless.", source: "Muhammad ﷺ (Muslim)" },
  { text: "None of you truly believes until he loves for his brother what he loves for himself.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "The best of people are those most beneficial to people.", source: "Muhammad ﷺ (Al-Tabarani)" },
  { text: "Allah loves that when one of you does a task, he does it with excellence.", source: "Muhammad ﷺ (Al-Bayhaqi)" },
  { text: "Whoever believes in Allah and the Last Day, let him speak good or remain silent.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Whoever believes in Allah and the Last Day, let him honor his neighbor.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Whoever believes in Allah and the Last Day, let him honor his guest.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "The Muslim is the one from whose tongue and hand people are safe.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Richness is not in many possessions; richness is the richness of the soul.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Be in this world as though you were a stranger or a traveler.", source: "Muhammad ﷺ (Bukhari)" },
  { text: "Whoever does not thank people has not thanked Allah.", source: "Muhammad ﷺ (Abu Dawud & Tirmidhi)" },
  { text: "The believer is not stung from the same hole twice.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Make things easy and do not make them difficult; give glad tidings and do not repel.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "The best of you are those with the best character.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "A good word is charity.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Do not belittle any good deed, even meeting your brother with a cheerful face.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Fear Allah wherever you are, follow a bad deed with a good one to erase it, and treat people with good character.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "Whoever relieves a believer's hardship in this world, Allah will relieve his hardship on the Day of Resurrection.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Allah does not look at your appearance or wealth, but at your hearts and your deeds.", source: "Muhammad ﷺ (Muslim)" },
  { text: "The best of you is the one who is best to his family.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "Truthfulness leads to righteousness, and righteousness leads to Paradise.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Whoever guides another to good will have a reward like the one who does it.", source: "Muhammad ﷺ (Muslim)" },
  { text: "The upper hand is better than the lower hand.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "No one eats better food than that which he eats from the work of his own hands.", source: "Muhammad ﷺ (Bukhari)" },
  { text: "Seeking knowledge is an obligation upon every Muslim.", source: "Muhammad ﷺ (Ibn Majah)" },
  { text: "Whoever does not show mercy to people, Allah will not show mercy to him.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "How wonderful is the affair of the believer — all of his affairs are good for him.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Tie your camel, then put your trust in Allah.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "The most complete of believers in faith are those best in character.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "Give the worker his wages before his sweat dries.", source: "Muhammad ﷺ (Ibn Majah)" },
  { text: "Whoever wakes secure in his home, healthy in body, with food for the day, has been given the whole world.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "The best charity is that given when you are healthy and hopeful of wealth.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Cleanliness is half of faith.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Purity is half of faith, and praise of Allah fills the scale.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Modesty brings nothing but good.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Modesty is part of faith.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Verily Allah is beautiful and loves beauty.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Patience is at the first strike.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "There are two blessings which many people lose: health and free time.", source: "Muhammad ﷺ (Bukhari)" },
  { text: "The strong man is not the good wrestler; the strong man is the one who controls himself when angry.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Kindness is not found in anything except that it beautifies it.", source: "Muhammad ﷺ (Muslim)" },
  { text: "He is not one of us who does not show mercy to our young and respect to our elders.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "Whoever is deprived of gentleness is deprived of all good.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Part of the excellence of a person's Islam is his leaving what does not concern him.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "A believer to another believer is like a building whose parts support one another.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "The best of you are those who learn the Qur'an and teach it.", source: "Muhammad ﷺ (Bukhari)" },
  { text: "There is no envy except in two: a man given wealth who spends it rightly, and a man given wisdom who acts by it and teaches it.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Beware of suspicion, for suspicion is the falsest of speech.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "A person is upon the religion of his close friend, so let each of you consider whom he befriends.", source: "Muhammad ﷺ (Abu Dawud & Tirmidhi)" },
  { text: "The example of a good companion and a bad one is like the seller of musk and the blacksmith's bellows.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Charity does not decrease wealth.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Whoever conceals the faults of another, Allah will conceal his faults in this world and the next.", source: "Muhammad ﷺ (Muslim)" },
  { text: "The supplication of a Muslim for his brother in his absence is answered.", source: "Muhammad ﷺ (Muslim)" },
  { text: "The two feet of a servant will not move on the Day of Judgment until he is asked about his life and how he spent it, and his knowledge and what he did with it.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "Whoever seeks the pleasure of Allah though it displeases the people, Allah will suffice him.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "This world is enjoyment, and the best enjoyment of this world is a righteous spouse.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Deeds are judged by their endings.", source: "Muhammad ﷺ (Bukhari)" },
  { text: "Whoever calls others to guidance will have a reward like the rewards of those who follow him.", source: "Muhammad ﷺ (Muslim)" },
  { text: "Whoever among you sees an evil, let him change it with his hand; if he cannot, then with his tongue; if he cannot, then with his heart.", source: "Muhammad ﷺ (Muslim)" },
  { text: "A man's spending on his family is a charity.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Whoever suppresses his anger while able to enact it, Allah will fill his heart with security and faith.", source: "Muhammad ﷺ (Abu Dawud)" },
  { text: "The believer who mixes with people and bears their harm has greater reward than one who does not.", source: "Muhammad ﷺ (Tirmidhi & Ibn Majah)" },
  { text: "The best of people are those who live long and do good deeds.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "The best of you are the best in paying off debts.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Whoever loves to meet Allah, Allah loves to meet him.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Every act of kindness is charity.", source: "Muhammad ﷺ (Bukhari & Muslim)" },
  { text: "Do not be people without minds of your own; if others do good, do good — and if they do wrong, do not be unjust.", source: "Muhammad ﷺ (Tirmidhi)" },
  { text: "The believer is a mirror to his brother.", source: "Muhammad ﷺ (Abu Dawud)" },
  { text: "Righteousness is good character.", source: "Muhammad ﷺ (Muslim)" },
  { text: "The believer is not one who eats his fill while his neighbor goes hungry.", source: "Muhammad ﷺ (Al-Bayhaqi)" },

  // — Companions (Sahaba) —
  { text: "Take account of yourselves before you are taken to account, and weigh your deeds before they are weighed.", source: "Umar ibn al-Khattab رضي الله عنه" },
  { text: "May Allah have mercy on the one who shows me my faults.", source: "Umar ibn al-Khattab رضي الله عنه" },
  { text: "Acquire knowledge before you become leaders.", source: "Umar ibn al-Khattab رضي الله عنه" },
  { text: "I have never regretted my silence; as for my speech, I have often regretted it.", source: "Umar ibn al-Khattab رضي الله عنه" },
  { text: "Whoever does not know evil is more likely to fall into it.", source: "Umar ibn al-Khattab رضي الله عنه" },
  { text: "Sit with those who repent often, for they have the tenderest hearts.", source: "Umar ibn al-Khattab رضي الله عنه" },
  { text: "I hate to see a man idle — working neither for this world nor the next.", source: "Umar ibn al-Khattab رضي الله عنه" },
  { text: "The worth of a person is measured by what he does well.", source: "Ali ibn Abi Talib رضي الله عنه" },
  { text: "Knowledge guards you, while you guard wealth.", source: "Ali ibn Abi Talib رضي الله عنه" },
  { text: "People are of two kinds: your brothers in faith, or your equals in humanity.", source: "Ali ibn Abi Talib رضي الله عنه" },
  { text: "Do not be a slave to another when Allah has created you free.", source: "Ali ibn Abi Talib رضي الله عنه" },
  { text: "The tongue of the wise is behind his heart, and the heart of the fool is behind his tongue.", source: "Ali ibn Abi Talib رضي الله عنه" },
  { text: "Today is action without reckoning, and tomorrow is reckoning without action.", source: "Ali ibn Abi Talib رضي الله عنه" },
  { text: "Anxiety over guaranteed provision, and neglect of required duty, are signs of a weak heart.", source: "Uthman ibn Affan رضي الله عنه" },
  { text: "Concern for this world is darkness in the heart; concern for the Hereafter is light in the heart.", source: "Uthman ibn Affan رضي الله عنه" },
  { text: "Knowledge without action is a tree without fruit.", source: "Abu Bakr as-Siddiq رضي الله عنه" },
];

@customElement("goals-metrics")
export class GoalsMetricsEl extends TailwindElement {
  private unsubGoals?: () => void;
  private unsubCommits?: () => void;
  // The quote needs no data, so it shows while goals and tasks load; waiting
  // for them pushed the whole page down once they arrived. It hides only for a
  // workspace that turns out to be empty.
  @state() private loaded = false;

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubGoals = bindStore(this, manaStore, (s) => s.goals);
    this.unsubCommits = bindStore(this, manaStore, (s) => s.commitments);
    void Promise.allSettled([manaStore.getState().loadGoals(), manaStore.getState().loadCommitments()])
      .then(() => { this.loaded = true; });
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubGoals?.();
    this.unsubCommits?.();
  }

  // Deterministic daily pick — same reminder all day, a new one tomorrow.
  private todaysReminder(): Reminder {
    const dayIndex = Math.floor(Date.now() / 86_400_000);
    return REMINDERS[dayIndex % REMINDERS.length]!;
  }

  // ﷺ is one wide glyph that fallback fonts draw at body-text size, which
  // reads as a smudge at 13px. Give it a little more room.
  private renderSource(source: string) {
    const parts = source.split("\ufdfa");
    if (parts.length === 1) return source;
    return parts.flatMap((part, i) =>
      i === 0 ? [part] : [html`<span class="inline-block text-[1.35em] leading-none align-[-0.15em]">\ufdfa</span>`, part],
    );
  }

  override render() {
    const s = manaStore.getState();
    const goals = s.goals.filter((g) => !g.archived);
    const commits = s.commitments;
    if (this.loaded && goals.length === 0 && commits.length === 0) return nothing;

    const r = this.todaysReminder();

    // The day's reminder opens the page; no visible title (2026-11-29:
    // the sidebar and tabs already say where you are). The title stays for
    // screen readers. The weekly count lives in the Weekly tab's Done row.
    return html`<section class="goals-metrics">
      <h1 class="sr-only">Goals</h1>
      <p class="goals-quote">
        <span class="goals-quote-text">${r.text}</span>
        <span class="goals-quote-source">${this.renderSource(r.source)}</span>
      </p>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goals-metrics": GoalsMetricsEl;
  }
}
