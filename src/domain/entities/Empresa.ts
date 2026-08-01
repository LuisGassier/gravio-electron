import type { Result } from '../shared/Result';
import { ResultFactory } from '../shared/Result';

export interface EmpresaProps {
  id?: string;
  empresa: string;
  claveEmpresa: number;
  prefijo: string;
  imprimeTickets?: boolean;
}

export class Empresa {
  readonly id: string | undefined;
  readonly empresa: string;
  readonly claveEmpresa: number;
  readonly prefijo: string;
  readonly imprimeTickets: boolean;

  private constructor(
    id: string | undefined,
    empresa: string,
    claveEmpresa: number,
    prefijo: string,
    imprimeTickets: boolean
  ) {
    this.id = id;
    this.empresa = empresa;
    this.claveEmpresa = claveEmpresa;
    this.prefijo = prefijo;
    this.imprimeTickets = imprimeTickets;
  }

  static create(props: EmpresaProps): Result<Empresa> {
    if (!props.empresa || props.empresa.trim().length === 0) {
      return ResultFactory.fail(new Error('El nombre de la empresa es requerido'));
    }

    if (!props.claveEmpresa || props.claveEmpresa <= 0) {
      return ResultFactory.fail(new Error('La clave de empresa debe ser mayor a 0'));
    }

    const prefijoRegex = /^[A-Z]{2,20}(-[A-Z]{2,20})*$/;
    if (!props.prefijo || !prefijoRegex.test(props.prefijo)) {
      return ResultFactory.fail(
        new Error('El prefijo debe contener solo letras mayúsculas y guiones (ej. MCUA o PALA-MCUA)')
      );
    }

    return ResultFactory.ok(
      new Empresa(
        props.id,
        props.empresa.trim(),
        props.claveEmpresa,
        props.prefijo.toUpperCase(),
        props.imprimeTickets ?? true
      )
    );
  }

  toObject(): EmpresaProps {
    return {
      id: this.id,
      empresa: this.empresa,
      claveEmpresa: this.claveEmpresa,
      prefijo: this.prefijo,
      imprimeTickets: this.imprimeTickets,
    };
  }
}
