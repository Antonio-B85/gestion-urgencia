import type { Categoria, EstadoPaciente, Paciente } from '../../src/domain/index.js';

const iso = (fechaHora: string): string => `${fechaHora}:00.000Z`;

/** Paciente triado esperando, con fechas `YYYY-MM-DDTHH:mm`. */
export function pacienteTriado(
  id: string,
  categoria: Categoria,
  triageAt: string,
  estado: Extract<EstadoPaciente, 'en_espera' | 'pendiente_de_box'> = 'en_espera',
): Paciente {
  return {
    paciente_id: id,
    estado,
    llegada_at: iso(triageAt),
    categoria_triage: categoria,
    triage_at: iso(triageAt),
    ultimo_evento_at: iso(triageAt),
  };
}

export function pacienteSinTriage(id: string, llegadaAt: string): Paciente {
  return {
    paciente_id: id,
    estado: 'en_espera',
    llegada_at: iso(llegadaAt),
    ultimo_evento_at: iso(llegadaAt),
  };
}

export function pacienteEnAtencion(id: string, categoria: Categoria, triageAt: string): Paciente {
  return {
    ...pacienteTriado(id, categoria, triageAt),
    estado: 'en_atencion',
    atencion_at: iso(triageAt),
    box: 'BOX-1',
  };
}

export function fecha(fechaHora: string): Date {
  return new Date(iso(fechaHora));
}
