const lightTheme = `
  color-scheme:light;--bg:#f7f8fa;--card:#ffffff;--fg:#172131;--muted:#475569;--border:#d5dae3;
  --link:#2444a2;--focus:#234aa8;--button:#234592;--button-fg:#ffffff;--danger:#9a263c;
  --good-text:#16684c;--good-bg:#e8f4ee;--warn-text:#795016;--warn-bg:#fbf2dd;
  --bad-text:#972638;--bad-bg:#fcecf0;--info-text:#1f5598;--info-bg:#eaf2ff;--neutral-bg:#edf0f4;
  --operational-fill:#31906b;--degraded-fill:#ac661d;--partial-fill:#b4552f;--outage-fill:#aa3348;--maintenance-fill:#396bb6;--unknown-fill:#7c899c;--accent:#3159ad;
  --overview-base:#f7f8f1;--overview-surface:#fff;--overview-foreground:#222923;--overview-muted:#4d5a4f;--overview-edge:#d4dcd1;
`;

const darkTheme = `
  color-scheme:dark;--bg:#121720;--card:#1a2230;--fg:#f0f3f7;--muted:#b3bfce;--border:#465267;
  --link:#adcbff;--focus:#9abfff;--button:#aac7fc;--button-fg:#121720;--danger:#ffacb5;
  --good-text:#90dfbf;--good-bg:#22382f;--warn-text:#ffcf82;--warn-bg:#3a3022;
  --bad-text:#ffb1bb;--bad-bg:#422934;--info-text:#adccff;--info-bg:#253750;--neutral-bg:#2a3445;
  --operational-fill:#65bd9d;--degraded-fill:#e3a259;--partial-fill:#e08b5c;--outage-fill:#eb7689;--maintenance-fill:#83adf3;--unknown-fill:#8a9ab0;--accent:#a5c3fc;
  --overview-base:#101713;--overview-surface:#19221c;--overview-foreground:#eff4ed;--overview-muted:#afc0b3;--overview-edge:#425046;
`;

export const statusCss = `
:root{${lightTheme}font-family:Inter,ui-sans-serif,system-ui,sans-serif;color:var(--fg);background:var(--bg);line-height:1.55;font-synthesis:none}
@media(prefers-color-scheme:dark){:root:not([data-status-theme="light"]){${darkTheme}}}
:root[data-status-theme="dark"]{${darkTheme}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg)}
button,select,input,textarea{font:inherit}
a{color:var(--link);text-underline-offset:.22em}
button:focus-visible,a:focus-visible,summary:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
button:disabled{cursor:not-allowed;opacity:.64}
h1,h2,h3,p{overflow-wrap:anywhere} h1,h2,h3{line-height:1.2;letter-spacing:-.025em}
h1{font-size:clamp(1.95rem,5vw,3.45rem);margin:.25rem 0 .65rem;text-wrap:balance}
h2{font-size:clamp(1.25rem,3vw,1.55rem);margin:0 0 1rem}
h3{font-size:1.08rem;margin:0}
p{margin:.35rem 0}
small,.meta{font-size:.875rem;color:var(--muted)}
.shell{width:min(calc(100% - 2rem),60rem);margin-inline:auto}
.sr-only,.skip-link:not(:focus){position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.skip-link:focus{position:absolute;inset:.5rem auto auto .75rem;z-index:2;background:var(--card);padding:.55rem .75rem}
.site-header{border-block-end:1px solid var(--border);background:var(--card)}
.header,.header-actions,.nav{display:flex;align-items:center;gap:.75rem;flex-wrap:wrap}
.header{min-height:5rem;justify-content:space-between;padding-block:.7rem}
.brand{display:flex;align-items:center;gap:.6rem;text-decoration:none;color:var(--fg);font-size:1.15rem;font-weight:800;line-height:1.15}
.brand small{border-inline-start:1px solid var(--border);padding-inline-start:.6rem;font-weight:600}
.brand-mark{max-inline-size:min(10rem,44vw);max-block-size:2.25rem;display:block;object-fit:contain;object-position:left center}
.brand-dark{display:none}
@media(prefers-color-scheme:dark){:root:not([data-status-theme="light"]) .brand-alternate .brand-light{display:none}:root:not([data-status-theme="light"]) .brand-dark{display:block}}
:root[data-status-theme="dark"] .brand-alternate .brand-light{display:none}:root[data-status-theme="dark"] .brand-dark{display:block}
.nav a{display:inline-flex;align-items:center;min-height:2.75rem;padding-inline:.2rem;margin-inline:.2rem;text-decoration:none;color:var(--muted);font-size:.9rem;font-weight:600}
.nav a[aria-current="page"]{color:var(--fg);text-decoration:underline;text-decoration-thickness:2px}
.theme-toggle,.copy-button,.pager a,.pager span,.history-link,.load-more summary{display:inline-flex;align-items:center;justify-content:center;min-height:2.75rem;padding:.4rem .75rem;border:1px solid var(--border);border-radius:.5rem;color:var(--fg);background:var(--card);cursor:pointer;text-align:center;font-weight:600;font-size:.9rem}
.theme-toggle[hidden],.copy-button[hidden]{display:none}
.theme-toggle{inline-size:2.75rem;flex:none;padding:0;font-size:1.2rem;line-height:1}
.theme-toggle [data-theme-icon]{display:none}
.theme-toggle[data-theme-next="dark"] [data-theme-icon="dark"],.theme-toggle[data-theme-next="light"] [data-theme-icon="light"]{display:inline}
.theme-toggle:hover,.copy-button:hover,.pager a:hover,.history-link:hover,.load-more summary:hover{border-color:var(--focus)}
.main-content{padding-block:clamp(1.75rem,5vw,3.4rem) 3.5rem}
.summary{padding:clamp(1.25rem,4vw,2.35rem);border:1px solid var(--border);background:var(--card);border-radius:1rem}
.summary .badge{margin-bottom:.5rem}
.summary h1{max-width:32ch}
.summary p,.page-heading p{max-width:65ch}
.status-pwa{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.6rem 1rem;margin-block:1.15rem 0;padding-block:.8rem;border-block:1px solid var(--border)}
.status-pwa h2{margin:0;font-size:1rem;letter-spacing:normal}
.status-pwa p{max-width:64ch;margin:.2rem 0 0}
.pwa-action{min-height:2.75rem;max-width:100%;padding:.4rem .75rem;border:1px solid var(--border);border-radius:.5rem;background:var(--card);color:var(--fg);cursor:pointer;font-size:.9rem;font-weight:650}
.pwa-action:hover{border-color:var(--focus)}
.pwa-action[aria-disabled="true"]{opacity:.7;cursor:progress}
.snapshot-meta{display:block;margin-top:.7rem}
.freshness-notice{margin-bottom:1.25rem;padding:.65rem .85rem;background:var(--warn-bg);color:var(--warn-text);border-radius:.55rem;font-size:.9rem}
.freshness-notice p{margin:0}
.section-block{margin-top:2.5rem}
.section-title{display:flex;align-items:baseline;justify-content:space-between;gap:.45rem 1rem;flex-wrap:wrap;margin-bottom:.8rem}
.section-title h2{margin:0}
.components,.event-list{display:grid;gap:.8rem}
.component,.component-group{min-width:0;border:1px solid var(--border);background:var(--card);border-radius:.8rem}
.component{padding:clamp(.9rem,3vw,1.25rem)}
.component-heading,.group-heading,.event-title{display:flex;justify-content:space-between;align-items:flex-start;gap:.45rem 1rem;flex-wrap:wrap}
.component-heading>div{min-width:0;flex:1 1 17rem}
.component p,.event p{color:var(--muted)}
.component-group>summary{cursor:pointer;padding:.8rem 1rem;list-style:none}
.component-group>summary::-webkit-details-marker,.load-more summary::-webkit-details-marker{display:none}
.group-heading{align-items:center}
.group-name{font-weight:750;display:flex;align-items:center;gap:.65rem;min-width:0;overflow-wrap:anywhere}
.group-name::before{content:"";display:inline-block;width:.46rem;height:.46rem;flex:0 0 .46rem;border-style:solid;border-color:currentColor;border-width:0 2px 2px 0;transform:rotate(-45deg);margin-inline:.1rem}
.component-group[open]>.group-heading .group-name::before{transform:rotate(45deg) translateY(-.13rem)}
.group-components{padding:.15rem 1rem .25rem}
.group-components .component{border:0;border-radius:0;padding-inline:0}
.group-components .component+.component{border-top:1px solid var(--border)}
.badge{display:inline-flex;align-items:center;gap:.4rem;align-self:start;border-radius:.35rem;padding:.28rem .5rem;font-size:.83rem;font-weight:700;max-width:100%;overflow-wrap:anywhere;background:var(--neutral-bg);color:var(--fg)}
.status-operational{color:var(--good-text);background:var(--good-bg)}
.status-degraded{color:var(--warn-text);background:var(--warn-bg)}
.status-partial_outage,.status-major_outage{color:var(--bad-text);background:var(--bad-bg)}
.status-maintenance{color:var(--info-text);background:var(--info-bg)}
.status-unknown{color:var(--muted);background:var(--neutral-bg)}
.status-light::before{content:"";width:.55rem;height:.55rem;border-radius:50%;background:currentColor;flex:none}
.availability{margin-top:1.15rem;min-width:0}
.availability-head,.availability-axis{display:flex;justify-content:space-between;gap:.3rem .75rem;flex-wrap:wrap;align-items:baseline}
.availability-head strong{font-size:1.15rem;font-variant-numeric:tabular-nums}
.availability-axis{font-size:.75rem;color:var(--muted);margin-top:.25rem}
.availability-days{display:grid;grid-template-columns:repeat(var(--bars),minmax(0,1fr));gap:2px;margin:.22rem 0 0;padding:0;list-style:none}
.availability-days li{min-width:0}
.day-button{display:flex;align-items:center;justify-content:center;width:100%;padding:.12rem 0;min-height:2.75rem;background:transparent;border:0;cursor:pointer;color:var(--public-unknown,var(--unknown-fill));border-radius:.2rem}
.day-button svg{display:block;width:100%;height:1.6rem;overflow:visible;fill:currentColor}
.day-button:focus-visible,.day-button:hover{outline:2px solid var(--focus);outline-offset:0;position:relative;z-index:1}
.day-operational{color:var(--public-operational,var(--operational-fill))}
.day-operational_with_notice{color:var(--public-degraded,var(--degraded-fill))}
.day-partial_outage{color:var(--partial-fill)}
.day-major_outage{color:var(--public-outage,var(--outage-fill))}
.day-maintenance{color:var(--public-maintenance,var(--maintenance-fill))}
.day-base{fill:color-mix(in srgb,var(--muted) 66%,var(--card))}
.day-operational .day-base{fill:color-mix(in srgb,currentColor 16%,color-mix(in srgb,var(--muted) 66%,var(--card)))}
.day-unknown .day-base{fill:color-mix(in srgb,var(--public-unknown,var(--unknown-fill)) 32%,var(--card))}
.day-impact{fill:currentColor}
.day-popover{display:none;position:fixed;inset:var(--popover-top,auto) auto var(--popover-bottom,1rem) var(--popover-left,max(1rem,calc((100vw - 18rem)/2)));margin:0;width:min(calc(100vw - 2rem),18rem);max-height:min(21rem,var(--popover-room,calc(100dvh - 2rem)));overflow:auto;border:1px solid var(--border);border-radius:.65rem;padding:.9rem;background:var(--card);color:var(--fg);box-shadow:0 .6rem 1.75rem #0004;font-size:.9rem;z-index:2}
.day-popover:popover-open{display:block}
.day-popover[data-open="true"]{display:block}
.day-popover h4{margin:0 0 .3rem;color:var(--fg)}
.day-popover p{margin:.15rem 0}
.day-popover dl,.event-data,.detail-data{margin:.5rem 0}
.day-popover dl>div,.event-data>div,.detail-data>div{display:flex;align-items:baseline;gap:.35rem .65rem;flex-wrap:wrap}
.day-popover dt,.event-data dt,.detail-data dt{color:var(--muted)}
.day-popover dd,.event-data dd,.detail-data dd{margin:0;font-variant-numeric:tabular-nums;font-weight:650}
.day-popover ul{margin:.25rem 0 0;padding-inline-start:1.1rem}
.event-list{gap:0;border-block-start:1px solid var(--border)}
.event{padding:1rem 0;border-block-end:1px solid var(--border)}
.event-title{align-items:baseline}
.event-title h3{min-width:0}
.event-data,.detail-data{display:flex;gap:.15rem 1rem;flex-wrap:wrap;font-size:.88rem}
.history-link{margin-top:.9rem}
.page-heading{margin-bottom:1.65rem}
.page-heading h1{margin:.55rem 0}
.page-heading .badge{margin:.25rem .4rem .25rem 0}
.crumb{display:inline-flex;align-items:center;min-height:2.75rem;font-size:.9rem}
.pager{display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap;margin-block:1.4rem}
.pager span[aria-disabled="true"]{color:var(--muted);cursor:default;background:transparent}
.pager .page-index{border:0;background:transparent;cursor:default}
.quarter-component{margin-block:.65rem}
.month-log{margin-block:1.55rem}
.month-log h3{margin-bottom:.6rem}
.load-more{margin-top:.75rem}
.load-more summary{list-style:none}
.load-more summary .show-less,.load-more[open]>summary .show-more{display:none}
.load-more[open]>summary .show-less{display:inline}
.load-more-events{margin-top:.65rem}
.chip-list{display:flex;gap:.4rem;flex-wrap:wrap;list-style:none;padding:0;margin:.65rem 0}
.chip-list li{border:1px solid var(--border);border-radius:.45rem;padding:.24rem .5rem;background:var(--card);font-size:.85rem;overflow-wrap:anywhere}
.detail-card{border:1px solid var(--border);border-radius:.8rem;background:var(--card);padding:clamp(1rem,4vw,1.8rem)}
.detail-card p{max-width:70ch}
.incident-timeline{padding-inline-start:1.45rem;list-style:disc}
.incident-timeline li{padding:0 0 .95rem .15rem;color:var(--fg)}
.incident-timeline li::marker{color:var(--public-accent,var(--accent))}
.incident-timeline time{display:block}
.incident-timeline p{white-space:pre-wrap}
.markdown{overflow-wrap:anywhere}
.markdown pre,.api-example pre{overflow:auto;padding:.85rem;border:1px solid var(--border);border-radius:.55rem;background:var(--bg);font-size:.84rem}
.markdown a{overflow-wrap:anywhere}
.markdown blockquote{margin-inline:0;padding-inline-start:.8rem;border-inline-start:1px solid var(--border)}
.api-endpoint{margin-top:1rem;border-block-start:1px solid var(--border);padding:.9rem 0}
.api-endpoint summary{cursor:pointer;font-weight:750;min-height:2.75rem;overflow-wrap:anywhere}
.api-endpoint summary code{font-size:.9rem}
.api-example{min-width:0}
.api-example-head{display:flex;justify-content:space-between;align-items:center;gap:.45rem;flex-wrap:wrap}
.api-example-head h3{margin:0}
.api-example pre{max-height:24rem;margin:.4rem 0 0}
.copy-feedback{margin:.35rem 0;color:var(--muted);min-height:1.3em}
.site-footer{display:flex;justify-content:center;border-top:1px solid var(--border);padding-block:1rem 1.5rem}
.site-footer-project{display:inline-flex;flex-direction:column;align-items:center;gap:.45rem;max-width:100%;padding:.25rem;border-radius:.6rem;color:var(--muted);font-size:.75rem;font-weight:600;text-decoration:none}
.site-footer-project img{display:block;width:min(12rem,75vw);height:auto;aspect-ratio:32/7;object-fit:cover;border-radius:.375rem}
.site-footer-project span{display:inline-flex;align-items:center;gap:.35rem}
.site-footer-project:hover{color:var(--fg)}
.site-footer-project:hover span{text-decoration:underline}
.admin-link{color:var(--muted);font-size:.9rem}
.component form{display:grid;gap:.75rem;margin-top:.75rem}
.component label,.audit-filters label{display:grid;gap:.25rem;font-weight:700}
.component input,.component textarea,.component select,.audit-filters input,.audit-filters select{width:100%;border:1px solid var(--border);border-radius:.45rem;background:var(--bg);color:var(--fg);padding:.55rem}
.component textarea{min-height:5rem;resize:vertical}
.component button[data-variant],.confirm-actions button[data-variant]{border:1px solid var(--button);border-radius:.45rem;background:var(--button);color:var(--button-fg);padding:.55rem .8rem;cursor:pointer;width:max-content;max-width:100%}
.component button[data-variant="outline"],.confirm-actions button[data-variant="outline"]{background:var(--card);color:var(--fg);border-color:var(--border)}
.component button[data-variant="destructive"],.confirm-actions button[data-variant="destructive"]{color:var(--danger);background:var(--bad-bg);border-color:var(--danger)}
.checkbox{display:flex!important;align-items:center;gap:.5rem}.checkbox input{width:auto!important}.field-error{color:var(--danger);font-weight:600}
.form-message{margin:0;color:var(--muted)}
.admin-list{display:grid;gap:.75rem;padding-left:1.25rem}
.admin-list li{padding:.5rem 0}
.admin-list details{border:1px solid var(--border);border-radius:.55rem;padding:.65rem;background:var(--bg)}
.admin-list summary{cursor:pointer;font-weight:700}
.inline-form{grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));align-items:end}
.reorder-form{grid-template-columns:minmax(7rem,12rem) auto;align-items:end}
.audit-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));gap:.75rem;align-items:end}
.confirm-dialog{width:min(calc(100% - 2rem),32rem);border:1px solid var(--border);border-radius:.85rem;background:var(--card);color:var(--fg);padding:1.25rem}
.confirm-dialog::backdrop{background:#0009}
.confirm-actions{display:flex;justify-content:flex-end;gap:.5rem;margin-top:1rem;flex-wrap:wrap}
@media(max-width:52rem){.availability-days{grid-template-columns:repeat(var(--bars-narrow),minmax(0,1fr))}}
@media(max-width:36rem){.header{gap:.35rem}.header-actions{width:100%;justify-content:space-between}.nav{gap:.45rem}.availability-days{gap:1px;grid-template-columns:repeat(var(--bars-small),minmax(0,1fr))}.day-button svg{height:1.45rem}.pager .page-index{display:none}}
@media(max-width:24rem){.availability-days{grid-template-columns:repeat(var(--bars-tiny),minmax(0,1fr))}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important;animation:none!important}}

/* Public overview and historical archive */
.status-overview{
  --overview-brand:var(--public-accent,var(--accent));
  --bg:color-mix(in srgb,var(--overview-brand) 10%,var(--overview-base));
  --card:color-mix(in srgb,var(--overview-brand) 4%,var(--overview-surface));
  --border:color-mix(in srgb,var(--overview-brand) 15%,var(--overview-edge));
  --neutral-bg:color-mix(in srgb,var(--card) 64%,var(--border));
  --fg:var(--overview-foreground);
  --muted:var(--overview-muted);
  --link:color-mix(in srgb,var(--overview-brand) 35%,var(--fg));
  --focus:var(--link);
  min-height:100vh;
  background:linear-gradient(155deg,color-mix(in srgb,var(--overview-brand) 26%,var(--bg)),transparent 54rem),var(--bg);
}
.status-overview .shell{width:min(calc(100% - 2rem),70rem)}
.status-overview .site-header{background:transparent;border:0}
.status-overview .header{min-height:8.5rem}
.status-overview .brand>span{flex:none}
.status-overview .brand-mark{max-inline-size:min(11rem,55vw);max-block-size:none;width:100%;height:auto}
.status-overview .brand small{max-width:22ch;line-height:1.35;color:var(--fg)}
.status-overview .main-content{margin-block:.25rem 2.5rem;padding:clamp(1rem,4vw,2.75rem);border:1px solid var(--border);border-radius:1rem;background:var(--card)}
.status-overview .summary{background:transparent;border:0;border-radius:0;padding:0 0 1.6rem;text-align:center}

.overview-lead{display:flex;justify-content:center;align-items:center;gap:.8rem;text-align:left}
.overview-icon{display:grid;place-items:center;flex:none;width:2.4rem;height:2.4rem;border-radius:50%;background:var(--neutral-bg);color:var(--muted);font-size:1.25rem;font-weight:750;line-height:1}
.summary[data-overview-state="OPERATIONAL"] .overview-icon{color:var(--good-text);background:var(--good-bg)}
.summary[data-overview-state="DEGRADED"] .overview-icon{color:var(--warn-text);background:var(--warn-bg)}
.summary[data-overview-state="PARTIAL_OUTAGE"] .overview-icon,.summary[data-overview-state="MAJOR_OUTAGE"] .overview-icon{color:var(--bad-text);background:var(--bad-bg)}
.summary[data-overview-state="MAINTENANCE"] .overview-icon{color:var(--info-text);background:var(--info-bg)}
.overview-lead h1,.status-overview .page-heading h1{font-size:clamp(1.45rem,3.3vw,2.25rem);margin:0;text-wrap:balance}
.status-overview .summary p{margin:.65rem auto 0}
.status-overview .snapshot-meta{margin-top:.55rem}
.status-overview .section-block{margin-top:2rem}
.status-overview .components{gap:.6rem}
.status-overview .component,.status-overview .component-group{background:transparent;border:0;border-radius:0}
.status-overview .component-group>summary{border-block:1px solid var(--border);background:var(--bg);padding:.68rem .8rem}
.status-overview .group-components{padding:0 .35rem}
.status-overview .component,.status-overview .group-components .component{padding:1.05rem 0 1.25rem}
.service-heading{display:flex;align-items:flex-start;gap:.55rem;min-width:0}
.service-heading h3{overflow-wrap:anywhere}
.service-state-icon{display:grid;place-items:center;flex:none;width:1.35rem;height:1.35rem;margin-top:.08rem;border-radius:50%;font-size:.92rem;font-weight:750;line-height:1}
.service-status-label,.service-description{color:var(--muted);font-size:.85rem;margin:.22rem 0 0}
.service-status-label{font-weight:650}
.status-overview .availability{margin-top:.65rem}
.status-overview .availability-head strong{font-size:1rem}
.status-overview .availability>p{color:var(--muted);font-size:.8rem}
.status-overview .availability-track{overflow-x:auto;overscroll-behavior-inline:contain;padding-block:.12rem .25rem;scrollbar-width:thin}
.status-overview .availability-days{grid-template-columns:repeat(var(--bars),minmax(24px,1fr));gap:2px}
.status-overview .availability-axis{min-width:calc(var(--bars) * 26px - 2px)}
.status-overview .day-button{border-radius:.2rem}
.status-overview .day-button svg{height:1.9rem}
.status-overview .quarter-component{border-top:1px solid var(--border);margin:0}
.status-overview .availability-quarter .availability-days{grid-template-columns:repeat(var(--bars),minmax(0,1fr));gap:2px}
.availability-quarter .day-button svg{height:2rem}
.quarter-axis{display:grid;align-items:center;min-height:2.75rem;color:var(--muted);font-size:.8rem;font-weight:650;letter-spacing:.025em;text-transform:uppercase}
.quarter-axis time:first-child{padding-inline-start:2.95rem}
.quarter-arrows{position:sticky;inset-inline-start:0;display:flex;justify-content:space-between;min-height:2.75rem;margin-top:-2.75rem;pointer-events:none}
.quarter-arrow,.quarter-arrow-space{display:grid;place-items:center;width:2.75rem;height:2.75rem}
.quarter-arrow{background:var(--card);color:var(--fg);border-radius:.35rem;font-size:1.6rem;line-height:1;text-decoration:none;pointer-events:auto}
.quarter-arrow:hover,.quarter-arrow:focus-visible{background:var(--neutral-bg);color:var(--link);text-decoration:none}
.quarter-arrow:focus-visible{outline-offset:-2px}
.status-overview .pager{border-block:1px solid var(--border);padding-block:.65rem}
.status-overview .pager .page-index{font-size:.84rem}

.month-pager{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:.55rem .8rem;border-block:1px solid var(--border);padding:.55rem 0;margin:0 0 .65rem}
.month-pager h2{margin:0;font-size:clamp(1.15rem,2.7vw,1.6rem);text-align:center}
.month-pager h2::first-letter{text-transform:uppercase}
.month-pager a,.month-pager>span{display:flex;align-items:center;justify-content:flex-start;gap:.55rem;min-height:2.75rem;padding:0 .55rem;color:var(--fg);font-weight:700;font-size:.875rem}
.month-pager>:last-child{justify-content:flex-end;text-align:right}
.month-pager>span[aria-disabled="true"]{color:var(--muted)}
.month-pager a>span{font-size:1.45rem;line-height:1}
.monthly-components .availability{margin:0;padding:1.1rem 0 1.25rem;border-block-end:1px solid var(--border)}
.monthly-components .availability-head{margin-bottom:.25rem}
.monthly-components .availability-head h3{font-size:clamp(1rem,2.2vw,1.25rem)}
.monthly-components .availability-head strong{color:var(--muted)}
.monthly-components .availability-track{padding-bottom:.35rem}
.monthly-components .day-button svg{height:2.3rem}
.period-link{font-size:.875rem;font-weight:650;display:inline-flex;gap:.4rem;align-items:center;min-height:2.75rem}
@media(max-width:52rem){
  .status-overview .availability-quarter .availability-days{grid-template-columns:repeat(var(--bars),minmax(24px,1fr))}
  .quarter-axis{min-width:calc(var(--bars) * 26px - 2px)}
}
@media(max-width:36rem){
  .status-overview .header{min-height:6.75rem;padding-block:1rem .4rem}
  .month-pager{grid-template-columns:1fr 1fr}
  .month-pager h2{grid-row:1;grid-column:1/-1;margin-top:.25rem}
  .monthly-components .day-button svg{height:1.75rem}
  .status-overview .brand-mark{max-inline-size:8.75rem}
  .status-overview .main-content{margin-top:.85rem}
  .status-overview .pager{display:grid;grid-template-columns:1fr 1fr}
  .status-overview .pager .page-index{display:flex;grid-row:1;grid-column:1/-1;min-height:2.1rem}
}
`;
