# Check of spec section 7a formulas and sources (checked 2026-12-03)

Spec: docs/specs/2026-12-03-server-dashboard-features-design.md

## 1. HUNT physical activity index (0-45)

Found in the code of the NTNU CERG-linked fitness calculator (https://fitnessage.miahealth.no/en; the CERG page
https://www.ntnu.edu/cerg/vo2max says the calculator is hosted there). Page labels are in the HTML; point values and
the formula are in its JavaScript bundle (under /_next/static/chunks/app/[lang]/ or sibling chunk).

**PA = frequency points x duration points x intensity points** (range 0-45)

| Question | Answer (verbatim) | Points |
|---|---|---|
| How often do you exercise? | Almost never or less than once a week | 0 |
| | Once a week | 1 |
| | 2-3 times a week | 2 |
| | Almost every day | 3 |
| How long is your workout each time? | Under 30 minutes | 1 |
| | 30 minutes or more | 1.5 |
| How hard do you exercise? | I take it easy without breathing hard or sweating | 0 |
| | Little hard breathing and sweating | 5 |
| | I go all out | 10 |

Code: `D*M*z` (frequency, duration, intensity points) is passed as the PA term. Max 3 x 1.5 x 10 = 45.

Corroboration:
- Peterman et al. 2020, Table 3 (PMC7428991) lists the Nes 2011 HUNT scale as 0-45. Its anchors fit: 2-3/week to daily
  (2.5) x sweat (5) x >60 min (1.5) = 18.75; daily (3) x sweat/exhaustion average (7.5) x 1.5 = 33.75; easy = 0.
  One row does not fit: "2-3/week, sweat, >60 min" is printed as 6, but these weights give 15. Unexplained.
- Lundgren et al. 2021 (PMC8048070), citing Nes 2011: frequency 0,0,1,2,3 and intensity 0,5,10 (no duration item).

Caveats:
- The Nes 2011 paper itself was not readable (closed access), so the weights are not verified against the primary paper.
- The HUNT3 questionnaire has four duration bands (<15, 15-30, 30-60, >60 min); the calculator asks only two. Mapping
  <30 -> 1 and >=30 -> 1.5 follows the calculator. A four-level weighting for this index was not found.
- DO NOT use the other HUNT coding (Kurtze type: frequency 0,0,1,2.5,5; intensity 1,2,3; duration 0.1,0.38,0.75,1.0;
  range 0-15), found in PMC3445602 and PMC12952053. It is a different index and does not go with these equations.
- ELSA study PMC13429898 uses a rough approximation (0,1,5,10). Not the real rule.

## 2. Nes 2011 equations

Spec: men 100.27 - 0.296 age + 0.226 PA - 0.369 WC - 0.155 RHR; women 74.736 - 0.247 age + 0.198 PA - 0.259 WC - 0.114 RHR.

- Matches Peterman 2020 Table 2 exactly (PMC7428991).
- Matches PMC13132283 (HUNT pain study, Nes a co-author) and PMC13429898; both print the women's constant as 74.74
  (rounding). No mismatch.
- Original paper: only the abstract was read (PMID 21502897). It confirms the predictors (age, waist, leisure PA,
  resting HR), n, R2 0.61/0.56 and SEE 5.70/5.14. Coefficients are not in the abstract: NOT verified against the primary.

Note: the miahealth calculator uses the BMI version, not waist (men 92.05 - 0.327 age - 0.933 BMI - 0.167 RHR + 0.257 PA;
women 70.77 - 0.244 age - 0.749 BMI - 0.107 RHR + 0.213 PA). It computes fitness age linearly, men (63.6 - VO2)/0.393,
women (51.6 - VO2)/0.328, VO2 clamped to 15-80 and age capped (80 or 90). The spec's decade-midpoint interpolation is a
different method (an app choice).
The CERG calculator FAQ describes resting HR as measured sitting after ten minutes; a wearable's overnight resting HR
is a different measurement.

## NTNU HUNT3 table

https://www.ntnu.edu/cerg/fitness-numbers : all 12 values match the spec (men 54,49,47,42,39,34; women 43,40,38,34,31,27).
About 4,600 healthy Norwegians aged 20-90, 2006-2008. The page does not mention decade-midpoint interpolation.

## 4. Other constants

- Banister TRIMP: duration x HRr x A e^(B HRr). Men 0.64, 1.92: Askow 2021 (source [10]). Women 0.86, 1.67: NOT in [10];
  found in Shaw et al. 2020 (PMC7240108): "A = 0.64 for men and 0.86 for women, B = 1.92 for men and 1.67 for women".
  Conflict: some sources (arXiv 2508.11613) use 0.64 for both sexes with k = 1.92/1.67. Banister's original not read.
- Tanaka 208 - 0.7 age: matches the abstract; full text (https://webs.um.es/jlyuste/documts/tanaka.pdf) gives
  "SD ~10 beats/min" (lab groups 7-11). Matches.
- SRI: SRI = 200 x Agreement/Cases - 100, Cases = valid epoch pairs 24 h apart (source [8]). Matches the spec, including
  excluding missing data. Source [8] also required at least 5 days (120 h) of valid overlapping data; the spec states no
  minimum.

## 3. Sources

P = primary study / original statement; S = secondary (review, meta-analysis, reproduction, web summary).

1. Doherty C, Baldwin M, Lambe R, Burke D, Altini M. "Readiness, recovery, and strain: an evaluation of composite health
   scores in consumer wearables." Translational Exercise Biomedicine, 2025. https://doi.org/10.1515/teb-2025-0001. S.
   Read: abstract via Crossref only (publisher page blocked). SUPPORTS 14 scores / 10 makers / validity unclear. The
   abstract does not use the phrase "no accepted reference standard".
2. Bellenger C, Siegel R, Stanley J, McGibbon K. AIS Best Practice Guidelines, resting HR and HRV in athletes, Nov 2023.
   The spec's URL redirects and then 404s. Working page: https://www.ausport.gov.au/ais/position_statements/heart-rate-variability
   (PDF link there is temporary). S (guideline). PARTLY:
   7-day rolling lnRMSSD, 60-day baseline: yes. Minimum readings is **3 per 7 days, not 4**. Band = rolling 60-day mean
   +/- SWC, SWC = 0.5 x CV (CV = SD/mean), i.e. about 0.5 SD: consistent.
3. Plews DJ, Laursen PB, Kilding AE, Buchheit M. "Evaluating training adaptation with heart-rate measures: a
   methodological comparison." Int J Sports Physiol Perform, 2013. https://doi.org/10.1123/ijspp.8.6.688. P (10 runners).
   Read: abstract via Crossref (ResearchGate blocked). PARTLY: supports weekly averaging of Ln rMSSD. The abstract says
   nothing on 4 readings, 60-day baseline, 0.5 SD, or differing definitions. Full text not read.
4. Vesterinen V, Nummela A, Heikura I, Laine T, Hynynen E, Botella J, Hakkinen K. "Individual endurance training
   prescription with heart rate variability." Med Sci Sports Exerc, 2016. https://pubmed.ncbi.nlm.nih.gov/26909534/. P
   (abstract). PARTLY: hard sessions only if HRV was **within** the SWC, "otherwise low-intensity". So above-normal also
   meant easy training in the trial; the spec shows "above" without advice. 40 recreational runners.
5. The URL (PMC8494094) is **the wrong paper**: Ramar K et al., "Sleep is essential to health: an AASM position
   statement", J Clin Sleep Med, 2021. No "7 hours" statement was found in the text retrieved: DOES NOT SUPPORT.
   Correct source: Watson NF, Badr MS, Belenky G, et al. "Recommended amount of sleep for a healthy adult: a joint
   consensus statement of the AASM and SRS." Sleep, 2015;38(6):843-844. https://pmc.ncbi.nlm.nih.gov/articles/PMC4434546/. P.
   SUPPORTS "7 or more hours" (scope: adults 18-60).
6. Ohayon M, Wickwire EM, Hirshkowitz M, et al. "National Sleep Foundation's sleep quality recommendations: first
   report." Sleep Health, 2017. https://pubmed.ncbi.nlm.nih.gov/28346153/. P (consensus). SUPPORTS no/less consensus on
   sleep architecture (abstract). The 85% efficiency cut-off is not in the abstract; seen only second-hand (PMC12316143
   attributes >=85% to Hirshkowitz 2015 / Ohayon 2017). Full text not read: PARTLY verified.
7. Schyvens AM, Peters B, Van Oost NC, Aerts JM, Masci F, Neven A, Dirix H, Wets G, Ross V, Verbraecken J. "A performance
   validation of six commercial wrist-worn wearable sleep-tracking devices for sleep stage scoring compared to
   polysomnography." Sleep Advances, 2025. https://pmc.ncbi.nlm.nih.gov/articles/PMC12038347/. P. SUPPORTS (kappa
   0.21-0.53, fair to moderate; Fitbit 0.41-0.42).
8. Trivedi R, Man H, Madut A, Mather M, Elder E, Dhillon HM, Brand A, Howle J, Mann G, DeFazio A, Amis T, Cain SW,
   Phillips AJK, Kairaitis K. "Irregular sleep/wake patterns are associated with reduced quality of life in post-treatment
   cancer patients." Front Neurosci, 2021. https://www.frontiersin.org/journals/neuroscience/articles/10.3389/fnins.2021.700923/full.
   S for the definition (it cites Phillips et al. 2017, not read). SUPPORTS the formula.
9. Windred DP, Burns AC, Lane JM, Saxena R, Rutter MK, Cain SW, Phillips AJK. "Sleep regularity is a stronger predictor
   of mortality risk than sleep duration." Sleep, 2023. https://pmc.ncbi.nlm.nih.gov/articles/PMC10782501. P. SUPPORTS.
10. Askow AT, Lobato AL, Arndts DJ, Jennings W, Kreutzer A, Erickson JL, Esposito PE, Oliver JM, Foster C, Jagim AR.
    "Session RPE load and training impulse are strongly correlated to GPS-derived measures of external load in NCAA
    Division I women's soccer athletes." J Funct Morphol Kinesiol, 2021;6:90. URL works. S for the formula. PARTLY: shows
    only 0.64 e^(1.92x), and applies it to women. For 0.86/1.67 cite Shaw JW, Springham M, Brown DD, Mattiussi AM,
    Pedlar CR, Tallent J, "The validity of the session RPE method ... in professional classical ballet dancers",
    Frontiers in Physiology, 2020, https://pmc.ncbi.nlm.nih.gov/articles/PMC7240108/.
11. Tanaka H, Monahan KD, Seals DR. "Age-predicted maximal heart rate revisited." J Am Coll Cardiol, 2001.
    https://pubmed.ncbi.nlm.nih.gov/11153730/. P. SUPPORTS (including ~10 bpm, from full text).
12. Coyne JOC, Coutts AJ, Newton RU, Haff GG. "The current state of subjective training load monitoring: follow-up and
    future directions." Sports Medicine - Open, 2022. https://pmc.ncbi.nlm.nih.gov/articles/PMC9012875. S. PARTLY: says
    ACWR beyond a very general approximation is "highly questionable". It is not a dedicated review of the ratio's
    statistical problems, and the passages read do not detail them or injury-risk numbers. Consider a better citation.
13. Peterman JE, Harber MP, Imboden MT, Whaley MH, Fleenor BS, Myers J, Arena R, Finch WH, Kaminsky LA. "Accuracy of
    nonexercise prediction equations for assessing longitudinal changes to cardiorespiratory fitness in apparently healthy
    adults: BALL ST cohort." J Am Heart Assoc, 2020. https://pmc.ncbi.nlm.nih.gov/articles/PMC7428991/. S. SUPPORTS.
    (Primary: Nes BM, Janszky I, Vatten LJ, Nilsen TIL, Aspenes ST, Wisloff U. Med Sci Sports Exerc 2011;43(11):2024-30.)
14. NTNU Cardiac Exercise Research Group, "Fitness numbers" web page (no authors/year/journal seen).
    https://www.ntnu.edu/cerg/fitness-numbers. S. SUPPORTS.
15. Zhang D, Shen X, Qi X. "Resting heart rate and all-cause and cardiovascular mortality in the general population: a
    meta-analysis." CMAJ, 2016. https://pmc.ncbi.nlm.nih.gov/articles/PMC4754196/. S. SUPPORTS (RR 1.09 per 10 bpm);
    authors note substantial heterogeneity and publication bias.
16. Paluch AE, Bajpai S, Bassett DR, et al. (Steps for Health Collaborative). "Daily steps and all-cause mortality: a
    meta-analysis of 15 international cohorts." Lancet Public Health, 2022. The Lancet PDF link was blocked; working:
    https://pmc.ncbi.nlm.nih.gov/articles/PMC9289978/. S. SUPPORTS (6,000-8,000 at >=60; 8,000-10,000 at <60).
    "Related harmonised cardiovascular analysis" (no link in spec): Paluch AE et al., Circulation 2023,
    https://pubmed.ncbi.nlm.nih.gov/36537288/ : association clear only in adults >=60, not significant in younger.

In-text links under Recovery:
- Dial et al. 2025, "Validation of nocturnal resting heart rate and heart rate variability in consumer wearables",
  Physiological Reports, https://pmc.ncbi.nlm.nih.gov/articles/PMC12367097/. P. SUPPORTS (13 adults; no Fitbit tested).
  Authors: Dial MB, Hollander ME, Vatne EA, Emerson AM, Edwards NA, Hagen JA.
- Bellenger CR, Fuller JT, Thomson RL, Davison K, Robertson EY, Buckley JD. "Monitoring athletic training status through
  autonomic heart rate regulation: a systematic review and meta-analysis." Sports Med, 2016.
  https://pubmed.ncbi.nlm.nih.gov/26888648/ (abstract; Springer link blocked). S. SUPPORTS.
