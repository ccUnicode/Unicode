import {
  AREA_IDS,
  type AreaId,
  type AreaProfile,
  type RecruitmentApplicationLinks,
  type RecruitmentStage,
} from './types';

export const DEFAULT_RECRUITMENT_STAGES: RecruitmentStage[] = [
  {
    id: 'stage-registration',
    name: '1.ª Etapa · Inscripción y Video',
    startsAt: null,
    endsAt: null,
    description: 'Recepción de postulaciones web y grabación del video de presentación.',
  },
  {
    id: 'stage-profile-review',
    name: '2.ª Etapa · Revisión de Perfiles',
    startsAt: null,
    endsAt: null,
    description: 'Evaluación inicial por los directores de cada área y filtro de afinidad.',
  },
  {
    id: 'stage-interviews',
    name: '3.ª Etapa · Entrevistas y Dinámicas',
    startsAt: null,
    endsAt: null,
    description: 'Entrevistas individuales o dinámicas grupales con las áreas correspondientes.',
  },
  {
    id: 'stage-results',
    name: '4.ª Etapa · Resultados e Inducción',
    startsAt: null,
    endsAt: null,
    description: 'Publicación de seleccionados, correos de bienvenida y onboarding.',
  },
];

export const DEFAULT_APPLICATION_LINKS: RecruitmentApplicationLinks = {
  publicCallPath: '/call',
  applicationFormPath: '/postular',
  externalFormUrl: null,
  guideUrl: null,
};

export const DEFAULT_AREA_PROFILES: Record<AreaId, AreaProfile> = {
  ID: {
    areaId: 'ID',
    summary: 'Desarrollo de software, investigación tecnológica y soluciones digitales para la comunidad UNICODE.',
    whatWeLookFor: [
      'Estudiantes apasionados por la tecnología, la programación y la innovación.',
      'Mentes curiosas con ganas de investigar y aprender nuevas herramientas de desarrollo.',
      'Capacidad para resolver problemas lógicos y proponer soluciones creativas.',
      'Compromiso para trabajar en proyectos colaborativos.',
    ],
    weValue: [
      'Conocimientos básicos de control de versiones (Git/GitHub).',
      'Interés en áreas como Desarrollo Web, Móvil, Ciencia de Datos o Inteligencia Artificial.',
      'Nociones de algoritmos y estructura de datos.',
    ],
    whatYouWin: [
      'Participación en proyectos reales de software y hardware.',
      'Espacio para experimentar con nuevas tecnologías sin miedo a equivocarse.',
      'Mentoría técnica de miembros experimentados.',
      'Networking con personas afines al desarrollo.',
    ],
    status: 'published',
  },
  GTH: {
    areaId: 'GTH',
    summary: 'Bienestar interno, clima organizacional, convocatorias y desarrollo del talento humano en UNICODE.',
    whatWeLookFor: [
      'Estudiantes con ganas de integrarse y ayudar a construir un buen clima organizacional dentro de UNICODE.',
      'Personas interesadas en apoyar la organización y ejecución de eventos institucionales, culturales, deportivos y de integración.',
      'Estudiantes con disposición para colaborar como staff en actividades de distintas áreas del centro cultural.',
      'Personas interesadas en la planificación de actividades recreativas e integraciones.',
    ],
    weValue: [
      'Actitud de servicio y disposición para apoyar.',
      'Responsabilidad y compromiso con las tareas asumidas.',
      'Buena comunicación y trato cordial con otras personas.',
      'Capacidad para trabajar en equipo y adaptarse a diferentes situaciones.',
    ],
    whatYouWin: [
      'Un espacio para desarrollarte a nivel personal y organizacional.',
      'Experiencia en gestión de talento, clima y trabajo en equipo.',
      'Oportunidad de interactuar con distintas áreas y ampliar tu red de contactos.',
      'Formación práctica en organización, coordinación y liderazgo.',
    ],
    status: 'published',
  },
  ACD: {
    areaId: 'ACD',
    summary: 'Fortalecimiento académico, material educativo, asesorías y talleres formativos para la comunidad estudiantil.',
    whatWeLookFor: [
      'Estudiantes con ganas de compartir conocimientos, experiencias y estrategias de estudio.',
      'Personas interesadas en participar en la creación de material académico como resoluciones de exámenes, clases grabadas y guías.',
      'Estudiantes con disposición para apoyar en asesorías académicas y actividades formativas.',
      'Personas motivadas en colaborar en talleres, cursos, ponencias y actividades extracurriculares.',
    ],
    weValue: [
      'Actitud colaborativa y vocación de apoyo.',
      'Responsabilidad y compromiso con las actividades asumidas.',
      'Capacidad para explicar desde la experiencia estudiantil.',
      'Interés por mejorar el acceso a material académico.',
    ],
    whatYouWin: [
      'Un espacio para aportar, aprender y crecer académicamente.',
      'Experiencia en creación de contenido académico y trabajo colaborativo.',
      'Oportunidad de impactar positivamente en la formación de otros estudiantes.',
    ],
    status: 'published',
  },
  RRPP: {
    areaId: 'RRPP',
    summary: 'Alianzas estratégicas, convenios con empresas, ponentes y representación institucional de UNICODE.',
    whatWeLookFor: [
      'Estudiantes comprometidos a avanzar con las tareas designadas para la correcta ejecución de los eventos de UNICODE.',
      'Personas con interés en aprender sobre relaciones públicas, alianzas estratégicas y networking.',
      'Estudiantes proactivos y con ganas de llevar adelante los proyectos.',
      'Buena comunicación escrita y verbal para la coordinación con empresas y ponentes.',
    ],
    weValue: [
      'Facilidad de palabra y desenvolvimiento.',
      'Interés en el ecosistema tecnológico y startups.',
      'Capacidad de organización y seguimiento de acuerdos.',
    ],
    whatYouWin: [
      'Desarrollo de una red de contactos profesional (Networking).',
      'Experiencia real negociando con empresas y gestionando alianzas.',
      'Mejora considerable de habilidades blandas y comunicación efectiva.',
    ],
    status: 'published',
  },
  DCC: {
    areaId: 'DCC',
    summary: 'Identidad visual, branding, estrategia de marketing, diseño gráfico y producción audiovisual de UNICODE.',
    whatWeLookFor: [
      'Estudiantes responsables y comprometidos.',
      'Apoyo en cobertura de eventos: fotos, clips, highlights y resúmenes.',
      'Interés en branding e identidad visual: afiches, plantillas, banners y piezas de difusión.',
      'Ser innovador y creativo para proponer ideas y trabajar en equipo.',
    ],
    weValue: [
      'Manejo de herramientas de diseño como Canva, Illustrator o Photoshop.',
      'Nociones de edición de video como CapCut o Filmora.',
      'Criterio estético y atención al detalle.',
    ],
    whatYouWin: [
      'Experiencia real en creación de contenido y comunicación.',
      'Aprendizaje práctico y trabajo colaborativo.',
      'Participación en proyectos y eventos con impacto en la comunidad.',
    ],
    status: 'published',
  },
  LGE: {
    areaId: 'LGE',
    summary: 'Planificación operativa, coordinación logística de eventos presenciales/virtuales y gestión de recursos.',
    whatWeLookFor: [
      'Estudiantes con ganas de organizar y ser parte activa de la ejecución de los eventos de UNICODE.',
      'Personas interesadas en apoyar actividades de recaudación de fondos e iniciativas.',
      'Estudiantes motivados en gestionar la logística de eventos: banners, coffee break, merch y recursos.',
      'Disposición para formar parte del staff designado en los eventos.',
    ],
    weValue: [
      'Actitud de servicio y disposición para apoyar.',
      'Organización y capacidad para resolver imprevistos.',
      'Iniciativa, creatividad y ganas de aprender.',
    ],
    whatYouWin: [
      'Experiencia en logística, gestión de eventos y recaudación de fondos.',
      'Participación en primera línea de los eventos de UNICODE.',
      'Formación práctica en organización, coordinación y trabajo bajo presión.',
    ],
    status: 'published',
  },
  FIN: {
    areaId: 'FIN',
    summary: 'Planificación presupuestaria, control financiero, rendición de cuentas y sostenibilidad económica de UNICODE.',
    whatWeLookFor: [
      'Estudiantes con interés en gestión financiera, presupuestos y control de gastos.',
      'Capacidad analítica y orden en el registro de ingresos y egresos.',
      'Compromiso ético, transparencia y trabajo coordinado con las demás áreas.',
    ],
    weValue: [
      'Manejo intermedio de hojas de cálculo (Excel / Google Sheets).',
      'Atención al detalle y organización documental.',
      'Proactividad para proponer estrategias de financiamiento sostenible.',
    ],
    whatYouWin: [
      'Experiencia práctica en gestión presupuestaria de una organización estudiantil.',
      'Participación en la viabilidad económica de proyectos y eventos.',
      'Desarrollo de criterio financiero y toma de decisiones.',
    ],
    status: 'published',
  },
};

export function mergeRecruitmentDefaults<T extends {
  stageDates?: RecruitmentStage[];
  applicationLinks?: RecruitmentApplicationLinks;
  areaProfiles?: Partial<Record<AreaId, AreaProfile>>;
}>(config: T): T & {
  stageDates: RecruitmentStage[];
  applicationLinks: RecruitmentApplicationLinks;
  areaProfiles: Record<AreaId, AreaProfile>;
} {
  const stageDates = Array.isArray(config.stageDates) && config.stageDates.length > 0
    ? config.stageDates.map((stage) => ({ ...stage }))
    : DEFAULT_RECRUITMENT_STAGES.map((stage) => ({ ...stage }));

  const applicationLinks: RecruitmentApplicationLinks = {
    ...DEFAULT_APPLICATION_LINKS,
    ...(config.applicationLinks || {}),
  };

  const areaProfiles = {} as Record<AreaId, AreaProfile>;
  for (const areaId of AREA_IDS) {
    const fallback = DEFAULT_AREA_PROFILES[areaId];
    const saved = config.areaProfiles?.[areaId];
    areaProfiles[areaId] = saved
      ? {
          ...fallback,
          ...saved,
          areaId,
          whatWeLookFor: Array.isArray(saved.whatWeLookFor) ? [...saved.whatWeLookFor] : [...fallback.whatWeLookFor],
          weValue: Array.isArray(saved.weValue) ? [...saved.weValue] : [...fallback.weValue],
          whatYouWin: Array.isArray(saved.whatYouWin) ? [...saved.whatYouWin] : [...fallback.whatYouWin],
          proposal: saved.proposal ? { ...saved.proposal } : null,
        }
      : {
          ...fallback,
          whatWeLookFor: [...fallback.whatWeLookFor],
          weValue: [...fallback.weValue],
          whatYouWin: [...fallback.whatYouWin],
          proposal: null,
        };
  }

  return {
    ...config,
    stageDates,
    applicationLinks,
    areaProfiles,
  };
}
