// A made-up veteran who left the Army in 2012 and has worked civilian jobs
// since, with one job still current. Nobody real. Facts are few and exact on
// purpose, so anything extra in the AI output stands out.
module.exports = {
  passions: 'I like teaching people a job and watching them get good at it. I like walking into a messy operation and getting it running right. Coaching my daughter\'s softball team is the best part of my week.',
  strengths: 'My current boss told me I am the calmest person in the building when a day goes sideways. Two drivers I trained told me I was the first person who explained the why behind the safety rules.',
  aspirations: 'I want to move out of running daily operations and into safety and training full time, at a company where drivers and warehouse crews are taken seriously.',
  tableStakes: 'Home for dinner most nights. No overnight travel. I will not relocate, my kids are in school here.',
  tableStakesTags: [],
  careerThread: 'I end up being the one who trains people, whatever my title says.',
  resumeCertifications: ['OSHA 30-Hour General Industry, 2019'],
  resumeEducation: ['Associate degree, Business, community college, 2015'],
  resumeCompetencies: ['Coaching softball'],
  resumeBullets: null,
  sessionPrepNotes: '',
  roles: [
    {
      id: 'trial-1', title: 'Motor Transport Operator (88M), Squad Leader', organization: 'U.S. Army', startYear: '2006', endYear: '2012',
      whatIDid: 'Drove HETs and PLS trucks on convoys in Iraq, then led a squad of 9 as an E-5. Ran PMCS on the trucks and did the licensing training for new drivers in the company.',
      howIDidIt: 'I rode along with every new driver before I signed off on them. Did a walkaround with the whole squad before every mission.',
      impact: 'Licensed 31 drivers in my last two years. No rollovers in my squad.'
    },
    {
      id: 'trial-2', title: 'Warehouse Shift Supervisor', organization: 'Regional grocery distributor', startYear: '2012', endYear: '2016',
      whatIDid: 'Supervised the night shift, 22 people picking and loading for 60 stores.',
      howIDidIt: 'Paired every new hire with an experienced picker for their first two weeks. Posted the error numbers every morning so nobody was guessing.',
      impact: 'Mis-picks went from 4 percent to 1.5 percent. Turnover on my shift dropped but I do not have the number.'
    },
    {
      id: 'trial-3', title: 'Fleet and Delivery Manager', organization: 'Medical supply company', startYear: '2018', endYear: '2022',
      whatIDid: 'Ran 35 vans and 41 drivers delivering oxygen and medical equipment to homes. Owned DOT compliance and the driver files.',
      howIDidIt: 'Wrote the driver onboarding program myself because there was not one. Met with each driver after any incident to go over what happened before we talked about blame.',
      impact: 'Preventable accidents went from 14 a year to 5. Passed a DOT audit with no findings in 2021.'
    },
    {
      id: 'trial-4', title: 'Operations Manager', organization: 'Third-party logistics company', startYear: '2022', endYear: 'Present',
      whatIDid: 'Run a 3PL site with 85 people across two shifts. Own OTIF, the labor budget and the WMS rollout.',
      howIDidIt: 'Hold a ten minute standup with both shift leads every day. Built the WMS training with the floor leads so it was in their words.',
      impact: 'OTIF went from 91 to 97 percent. The WMS went live on the date we set.'
    }
  ],
  sessionPrepInput: 'I got out in 2012 and my resume is mostly civilian now. How much of the Army should I lead with, and how do I explain moving from operations into safety and training?',
  jobPostingText: 'Safety and Training Manager, regional food distributor. Lead driver and warehouse safety programs across four sites in two states. Build onboarding and recurring training for 300 drivers and warehouse associates. Own DOT and OSHA compliance and lead incident reviews. Required: bachelor\'s degree, 5+ years in transportation or warehouse safety, OSHA 30. Preferred: Certified Safety Professional (CSP), experience with a WMS. Travel between sites about 40 percent, with some overnight stays. Veterans encouraged to apply.',
  targets: [
    { jobTitle: 'Safety and Training Manager', companyOrIndustry: 'Food distribution' },
    { jobTitle: 'Driver Training Manager', companyOrIndustry: 'Transportation' }
  ]
};
