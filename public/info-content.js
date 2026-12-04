// info-content.js — how every stat is calculated, its limits and sources. Used
// by the page (window.INFO_CONTENT) and the tests (module.exports).
// Bracketed numbers refer to `references`. A field that is not known is omitted.
(() => {
  const stats = {
    hrvStatus: {
      title: 'HRV status',
      label: 'adapted from research',
      what: 'Whether your heart rate variability over the last week is below, within or above your own normal range.',
      how: [
        'Mean of ln(HRV) over the 7 days ending on the date, needing at least 4 readings [2][3].',
        'Baseline: the 60 days before those 7, needing at least 14 readings.',
        'Normal range: baseline mean ± 0.5 SD [2].',
        'Within: train as planned. Below: go easier. Above: no advice shown [4].',
      ],
      inputs: 'The daily HRV value from your tracker.',
      limits: [
        'The 4-reading minimum, the 60-day baseline and the 0.5 SD width are conventions chosen by this app; the 14-reading baseline minimum is an app estimate.',
        '[2] is a guideline (a secondary source). It also uses a 7-day mean, a 60-day baseline and a band of about 0.5 SD, but its minimum is 3 readings per 7 days, not 4. [3] supports only the weekly averaging of ln rMSSD.',
        '[4] tested hard sessions only when HRV was within the range, otherwise low intensity. So above normal also meant easy training in that trial. It studied 40 recreational runners.',
      ],
      refs: [2, 3, 4],
    },
    recovery: {
      title: 'Recovery',
      label: 'app estimate',
      what: 'How today compares with your own recent normal. About 50 is a typical day for you.',
      how: [
        'Each signal is compared with your previous 30 days (mean and SD): ln(HRV) higher is better, weight 0.5; resting heart rate lower is better, 0.25; minutes asleep more is better, 0.15; respiratory rate lower is better, 0.1.',
        'The weighted z-score is mapped through the normal curve to 1-99. Missing signals are left out and the other weights rescaled.',
        'Bands: 1-33 low, 34-66 moderate, 67-99 high.',
      ],
      inputs: 'Daily HRV, resting heart rate, minutes asleep and respiratory rate.',
      limits: [
        'The weights and bands are not research-derived.',
        'A 2025 review of 14 composite scores from 10 makers found their validity unclear [1] (only the abstract was read). No peer-reviewed validation of a composite recovery score against next-day outcomes was found in a limited search.',
        'Overnight resting heart rate from wearables was acceptably accurate and HRV varied by device, in 13 adults with no Fitbit tested [17].',
        'Resting HRV rose with positive adaptation but was largely unaffected by overreaching [18].',
      ],
      refs: [1, 17, 18],
    },
    sleep: {
      title: 'Sleep score',
      label: 'app estimate',
      what: 'How well last night met published targets for length, efficiency and regularity.',
      how: [
        'Duration: minutes asleep ÷ your sleep need (default 8 h), at most 1. Weight 0.5. Adults should get 7 hours or more [5].',
        'Efficiency: minutes asleep ÷ minutes in bed, full marks at 85% or more [6]. Weight 0.25.',
        'Regularity: your Sleep Regularity Index ÷ 100, from 0 to 1. Weight 0.25.',
        'A missing part is left out and the other weights rescaled. No minutes asleep means no score.',
      ],
      inputs: 'Minutes asleep and in bed, your sleep need setting and the Sleep Regularity Index.',
      limits: [
        'The weights, the 8 h default and the way the parts are combined are app estimates.',
        '[5] covers adults aged 18-60.',
        '[6] is only partly verified: the 85% cut-off is not in its abstract and was seen only second-hand.',
        'Sleep stages are not scored: there is less consensus on what they say about quality [6], and wrist devices stage sleep only fairly to moderately well [7].',
      ],
      refs: [5, 6, 7],
    },
    sri: {
      title: 'Sleep Regularity Index',
      label: 'published measure',
      what: 'How alike your sleep and wake times are from one day to the next. 100 means identical.',
      how: [
        'SRI = 200 × (minutes in the same asleep or awake state 24 h apart) ÷ (minutes compared) − 100 [8].',
        'Uses the 7 noon-to-noon days ending on the date. A day counts only if most of a sleep that is not a nap falls in it; naps still count as asleep minutes. Other days are left out, not counted as awake.',
        'Needs at least 5 days with data (an app estimate).',
        'Higher values were associated with lower mortality, more strongly than sleep duration [9].',
      ],
      inputs: 'Stored sleep sessions and their stages.',
      limits: [
        '[8] is a secondary source for the definition.',
        'The association in [9] does not show that changing your regularity changes your risk.',
        'A night without sleep looks like a night without the tracker, and is left out.',
      ],
      refs: [8, 9],
    },
    load: {
      title: 'Load',
      label: 'adapted from research',
      what: 'How much cardiovascular work the day held, from minute-by-minute heart rate.',
      how: [
        'For each minute x = (HR − resting HR) ÷ (max HR − resting HR), at most 1.',
        'TRIMP adds 0.64·e^(1.92x)·x per minute for men [10], and 0.86·e^(1.67x)·x for women [19].',
        'Only minutes with x of 0.3 or more count (app estimate).',
        'Resting HR is that day\'s value, otherwise the latest within the previous 30 days (app estimate).',
        'Max HR is your setting, otherwise 208 − 0.7 × age [11].',
        'The 0-21 gauge is 21 × (1 − e^(−TRIMP ÷ 100)) (app estimate).',
        'The 7-day and 28-day load lines are exponentially weighted averages: each day counts 2 ÷ (N + 1) of the value and the earlier average the rest, for N = 7 and 28. Days without load are left out.',
      ],
      inputs: 'The day\'s heart rate per minute, sex, resting heart rate and max heart rate.',
      limits: [
        'TRIMP was designed for exercise sessions, so an all-day total is an adaptation.',
        '[10] is a secondary source, shows only the 0.64 and 1.92 constants and applies them to women athletes. The women\'s constants rest on a secondary source [19], and some sources use others.',
        'The age formula for max heart rate has an error of about 10 bpm [11].',
        'No acute-to-chronic workload ratio or injury risk is shown: beyond a very general approximation that ratio is highly questionable [12].',
        'Minutes without heart rate add nothing, so a day of partial wear reads low.',
      ],
      refs: [10, 11, 12, 19],
    },
    fitnessAge: {
      title: 'Fitness age and VO₂peak',
      label: 'adapted from research',
      what: 'The age whose average fitness matches your estimated VO₂peak. The trend means more than the number.',
      how: [
        'Activity index = frequency × duration × intensity points (0-45) [22].',
        'Men: VO₂peak = 100.27 − 0.296·age + 0.226·index − 0.369·waist (cm) − 0.155·resting HR [13][20].',
        'Women: 74.736 − 0.247·age + 0.198·index − 0.259·waist − 0.114·resting HR [13][20].',
        'Average VO₂max for ages 20s, 30s, 40s, 50s, 60s, 70+: men 54, 49, 47, 42, 39, 34; women 43, 40, 38, 34, 31, 27 [14].',
        'Fitness age interpolates between decade midpoints and is limited to 20-75 (app estimates).',
        'Resting HR is the median of the last 7 days (app estimate).',
        'The range is the fitness age at VO₂peak plus and minus the standard error (men 5.70, women 5.14 mL/kg/min) [20].',
      ],
      inputs: 'Age from your profile, sex, waist and activity answers from Settings, and the median resting heart rate of the last 7 days.',
      limits: [
        'It is rough: the error is about 5-6 mL/kg/min, well over 10 years of fitness age on this table. The population studied was Norwegian.',
        'No official primary check of the coefficients: only the abstract of [20] was read, and they are taken from a secondary source [13].',
        'No official primary check of the activity-index weights either: they come from the code of a calculator [22].',
        'The official calculator uses BMI instead of waist and a different fitness-age conversion [22].',
        'Resting heart rate here is the tracker\'s value, not the seated measurement after ten minutes that the calculator\'s authors describe.',
      ],
      refs: [13, 14, 20, 22],
    },
    wearTime: {
      title: 'Wear time',
      label: 'app estimate',
      what: 'How long the tracker was on your wrist.',
      how: ['A gap of more than 5 minutes without a heart rate sample counts as not worn.'],
      inputs: 'Heart rate samples.',
      limits: ['A loose band or a failed sync looks the same as not wearing it.'],
      refs: [],
    },
    restingHr: {
      title: 'Resting heart rate',
      label: 'published measure',
      what: 'Context, not a score. Across populations each 10 bpm higher was associated with 9% higher all-cause mortality risk [15].',
      how: ['Shown as your tracker reports it.'],
      inputs: 'Daily resting heart rate.',
      limits: [
        'The authors of [15] note substantial heterogeneity and publication bias.',
        'A wearable\'s resting heart rate is not the seated measurement used in a clinic.',
        'An association in populations is not a prediction for one person.',
      ],
      refs: [15],
    },
    steps: {
      title: 'Steps',
      label: 'published measure',
      what: 'Context, not a score. More steps were associated with lower mortality, levelling off around 6,000-8,000 a day at age 60 or over and 8,000-10,000 under 60 [16].',
      how: ['Daily total as your tracker reports it.'],
      inputs: 'Daily steps.',
      limits: [
        'An association, not proof that walking more changes your risk.',
        'A related cardiovascular analysis found a clear association only in adults aged 60 or over, not significant in younger ones [21].',
      ],
      refs: [16, 21],
    },
    socialJetlag: {
      title: 'Social jetlag',
      label: 'adapted from research',
      what: 'How far your sleep moves between work days and free days: the gap between your usual mid-sleep on each.',
      how: [
        'Mid-sleep is the time halfway between falling asleep and waking, from main sleeps, not naps.',
        'A night is a work night if the date it ends on is one of your work days.',
        'The difference between the mean mid-sleep of free nights and of work nights, without a sign [23].',
        'Times are averaged on a circle, so 23:30 and 00:30 average to midnight.',
        'Over the 28 days ending on the date, needing at least 3 free and 5 work nights (app estimates).',
      ],
      inputs: 'Start and end of your main sleeps and your work days from Settings.',
      limits: [
        '[23] is a review that gives the formula (a secondary source).',
        'Work days repeat weekly: shift rotas, holidays and one-off days off are not known to the app, and day sleep is not handled.',
        'The window and the minimum numbers of nights are app estimates.',
        'It needs at least 2 work days a week: 28 days hold only 4 nights of a single one, and 5 are needed.',
      ],
      refs: [23],
    },
    sleepSpread: {
      title: 'Bedtime and wake spread',
      label: 'adapted from research',
      what: 'How much the time you fall asleep and the time you wake vary. Smaller means more regular [24].',
      how: [
        'The standard deviation of sleep onset and of wake time of your main sleeps, not naps.',
        'Times are taken on a circle, so 23:30 and 00:30 are one hour apart.',
        'Over the 28 days ending on the date, needing at least 7 nights (app estimates).',
      ],
      inputs: 'Start and end of your main sleeps.',
      limits: [
        'Only the abstract of the consensus statement [24] was read.',
        'The window and the 7-night minimum are app estimates.',
      ],
      refs: [24],
    },
    sleepDebt: {
      title: 'Sleep debt',
      label: 'app estimate',
      what: 'How much sleep you fell short of your need over the last two weeks.',
      how: [
        'For each of the 14 days ending on the date, your sleep need minus minutes asleep, naps included, if that is above zero. The shortfalls are added up.',
        'A longer sleep does not repay a shortfall.',
        'Needs at least 10 days with data. Missing days are not counted.',
        'The 14 days follow the length of the experiment in [25].',
      ],
      inputs: 'Minutes asleep and your sleep need setting.',
      limits: [
        '[25] does not validate this sum. Only its abstract was read.',
        'The window, the 10-day minimum and the sum itself are app estimates.',
        'Days without data make the total smaller than it may have been.',
      ],
      refs: [25],
    },
  };

  const references = [
    { n: 1, authors: 'Doherty C, Baldwin M, Lambe R, Burke D, Altini M', title: 'Readiness, recovery, and strain: an evaluation of composite health scores in consumer wearables', journal: 'Translational Exercise Biomedicine', year: 2025, url: 'https://doi.org/10.1515/teb-2025-0001', note: 'Secondary source. Abstract only.' },
    { n: 2, authors: 'Bellenger C, Siegel R, Stanley J, McGibbon K', title: 'AIS Best Practice Guidelines, resting HR and HRV in athletes', year: 2023, url: 'https://www.ausport.gov.au/ais/position_statements/heart-rate-variability', note: 'Guideline (secondary). Supports the 7-day mean, 60-day baseline and a band of about 0.5 SD; its minimum is 3 readings per 7 days, not the 4 used here.' },
    { n: 3, authors: 'Plews DJ, Laursen PB, Kilding AE, Buchheit M', title: 'Evaluating training adaptation with heart-rate measures: a methodological comparison', journal: 'Int J Sports Physiol Perform', year: 2013, url: 'https://doi.org/10.1123/ijspp.8.6.688', note: '10 runners, abstract only. Supports weekly averaging of ln rMSSD only.' },
    { n: 4, authors: 'Vesterinen V, Nummela A, Heikura I, Laine T, Hynynen E, Botella J, Häkkinen K', title: 'Individual endurance training prescription with heart rate variability', journal: 'Med Sci Sports Exerc', year: 2016, url: 'https://pubmed.ncbi.nlm.nih.gov/26909534/', note: 'Abstract only. Hard sessions within the range, otherwise low intensity.' },
    { n: 5, authors: 'Watson NF, Badr MS, Belenky G, et al.', title: 'Recommended amount of sleep for a healthy adult: a joint consensus statement of the AASM and SRS', journal: 'Sleep', year: 2015, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC4434546/', note: 'Supports 7 or more hours for adults aged 18-60.' },
    { n: 6, authors: 'Ohayon M, Wickwire EM, Hirshkowitz M, et al.', title: 'National Sleep Foundation\'s sleep quality recommendations: first report', journal: 'Sleep Health', year: 2017, url: 'https://pubmed.ncbi.nlm.nih.gov/28346153/', note: 'Partly verified: the 85% cut-off was seen only second-hand.' },
    { n: 7, authors: 'Schyvens AM, Peters B, Van Oost NC, Aerts JM, Masci F, Neven A, Dirix H, Wets G, Ross V, Verbraecken J', title: 'A performance validation of six commercial wrist-worn wearable sleep-tracking devices for sleep stage scoring compared to polysomnography', journal: 'Sleep Advances', year: 2025, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12038347/' },
    { n: 8, authors: 'Trivedi R, Man H, Madut A, Mather M, Elder E, Dhillon HM, Brand A, Howle J, Mann G, DeFazio A, Amis T, Cain SW, Phillips AJK, Kairaitis K', title: 'Irregular sleep/wake patterns are associated with reduced quality of life in post-treatment cancer patients', journal: 'Front Neurosci', year: 2021, url: 'https://www.frontiersin.org/journals/neuroscience/articles/10.3389/fnins.2021.700923/full', note: 'Secondary source for the definition; supports the formula.' },
    { n: 9, authors: 'Windred DP, Burns AC, Lane JM, Saxena R, Rutter MK, Cain SW, Phillips AJK', title: 'Sleep regularity is a stronger predictor of mortality risk than sleep duration', journal: 'Sleep', year: 2023, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10782501' },
    { n: 10, authors: 'Askow AT, Lobato AL, Arndts DJ, Jennings W, Kreutzer A, Erickson JL, Esposito PE, Oliver JM, Foster C, Jagim AR', title: 'Session RPE load and training impulse are strongly correlated to GPS-derived measures of external load in NCAA Division I women\'s soccer athletes', journal: 'J Funct Morphol Kinesiol', year: 2021, url: 'https://pdfs.semanticscholar.org/4e71/b9fcb4fb3170450e6e0ef9b79da67493906c.pdf', note: 'Secondary source for the formula; shows only 0.64 and 1.92.' },
    { n: 11, authors: 'Tanaka H, Monahan KD, Seals DR', title: 'Age-predicted maximal heart rate revisited', journal: 'J Am Coll Cardiol', year: 2001, url: 'https://pubmed.ncbi.nlm.nih.gov/11153730/' },
    { n: 12, authors: 'Coyne JOC, Coutts AJ, Newton RU, Haff GG', title: 'The current state of subjective training load monitoring: follow-up and future directions', journal: 'Sports Medicine - Open', year: 2022, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC9012875', note: 'Secondary, partial support: not a dedicated review of the ratio\'s statistical problems.' },
    { n: 13, authors: 'Peterman JE, Harber MP, Imboden MT, Whaley MH, Fleenor BS, Myers J, Arena R, Finch WH, Kaminsky LA', title: 'Accuracy of nonexercise prediction equations for assessing longitudinal changes to cardiorespiratory fitness in apparently healthy adults: BALL ST cohort', journal: 'J Am Heart Assoc', year: 2020, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7428991/', note: 'Secondary source for the equations of [20].' },
    { n: 14, authors: 'NTNU Cardiac Exercise Research Group', title: 'Fitness numbers', url: 'https://www.ntnu.edu/cerg/fitness-numbers', note: 'Web page (secondary).' },
    { n: 15, authors: 'Zhang D, Shen X, Qi X', title: 'Resting heart rate and all-cause and cardiovascular mortality in the general population: a meta-analysis', journal: 'CMAJ', year: 2016, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC4754196/' },
    { n: 16, authors: 'Paluch AE, Bajpai S, Bassett DR, et al. (Steps for Health Collaborative)', title: 'Daily steps and all-cause mortality: a meta-analysis of 15 international cohorts', journal: 'Lancet Public Health', year: 2022, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC9289978/' },
    { n: 17, authors: 'Dial MB, Hollander ME, Vatne EA, Emerson AM, Edwards NA, Hagen JA', title: 'Validation of nocturnal resting heart rate and heart rate variability in consumer wearables', journal: 'Physiological Reports', year: 2025, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12367097/' },
    { n: 18, authors: 'Bellenger CR, Fuller JT, Thomson RL, Davison K, Robertson EY, Buckley JD', title: 'Monitoring athletic training status through autonomic heart rate regulation: a systematic review and meta-analysis', journal: 'Sports Med', year: 2016, url: 'https://pubmed.ncbi.nlm.nih.gov/26888648/', note: 'Secondary source. Abstract only.' },
    { n: 19, authors: 'Shaw JW, Springham M, Brown DD, Mattiussi AM, Pedlar CR, Tallent J', title: 'The Validity of the Session Rating of Perceived Exertion Method for Measuring Internal Training Load in Professional Classical Ballet Dancers', journal: 'Frontiers in Physiology', year: 2020, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7240108/', note: 'Secondary source for the constants.' },
    { n: 20, authors: 'Nes BM, Janszky I, Vatten LJ, Nilsen TIL, Aspenes ST, Wisloff U', journal: 'Med Sci Sports Exerc', year: 2011, note: 'Original equations, 43(11):2024-30, PMID 21502897. Abstract only: coefficients not verified.' },
    { n: 21, authors: 'Paluch AE et al.', journal: 'Circulation', year: 2023, url: 'https://pubmed.ncbi.nlm.nih.gov/36537288/' },
    { n: 22, url: 'https://fitnessage.miahealth.no/en', note: 'NTNU CERG-linked fitness calculator.' },
    { n: 23, authors: 'Caliandro R, Streng AA, van Kerkhof LWM, van der Horst GTJ, Chaves I', title: 'Social Jetlag and Related Risks for Human Health: A Timely Review', journal: 'Nutrients', year: 2021, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC8707256/', note: 'Review (secondary source), giving Wittmann\'s formula.' },
    { n: 24, authors: 'Sletten TL, Weaver MD, Foster RG, Gozal D, Klerman EB, Rajaratnam SMW, Roenneberg T, Takahashi JS, Turek FW, Vitiello MV, Young MW, Czeisler CA', title: 'The importance of sleep regularity: a consensus statement of the National Sleep Foundation sleep timing and variability panel', journal: 'Sleep Health', year: 2023, url: 'https://pubmed.ncbi.nlm.nih.gov/37684151/', note: 'National Sleep Foundation consensus statement. Abstract only.' },
    { n: 25, authors: 'Van Dongen HP, Maislin G, Mullington JM, Dinges DF', title: 'The cumulative cost of additional wakefulness: dose-response effects on neurobehavioral functions and sleep physiology from chronic sleep restriction and total sleep deprivation', journal: 'Sleep', year: 2003, url: 'https://pubmed.ncbi.nlm.nih.gov/12683469/', note: 'Abstract only. Its experiment lasted 14 days.' },
  ];

  // Heart rhythm data is not a score, so it has no label or references.
  const heartRhythm = [
    'ECG results, average heart rate, waveforms and irregular rhythm notifications are shown as your device and Google report them.',
    'This is not a diagnosis. The app does not analyse the waveform or add its own interpretation. Talk to a doctor if you are concerned.',
    'The waveform is drawn in mV: each sample divided by the scaling factor the device reports.',
    'Home points out an atrial fibrillation result or an irregular rhythm notification from the last 14 days.',
  ];

  const content = { stats, references, heartRhythm };
  if (typeof module !== 'undefined') module.exports = content;
  else window.INFO_CONTENT = content;
})();
