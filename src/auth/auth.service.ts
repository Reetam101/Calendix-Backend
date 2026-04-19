import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { Role } from '../common/enums/role.enum';
import { UsersService } from '../users/users.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const existing = await this.usersService.findByEmail(dto.email);
    if (existing) {
      throw new BadRequestException('Email is already registered.');
    }

    const password = await bcrypt.hash(dto.password, 10);
    const user = await this.usersService.create({
      email: dto.email,
      password,
      displayName: dto.displayName,
      role: dto.role ?? Role.User,
    });

    return this.buildAuthResponse(
      user.id,
      user.email,
      user.role,
      user.displayName,
    );
  }

  async login(dto: LoginDto) {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    const passwordValid = await bcrypt.compare(dto.password, user.password);
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    return this.buildAuthResponse(
      user.id,
      user.email,
      user.role,
      user.displayName,
    );
  }

  private async buildAuthResponse(
    userId: string,
    email: string,
    role: Role,
    displayName: string,
  ) {
    const accessToken = await this.jwtService.signAsync({
      sub: userId,
      email,
      role,
    });

    return {
      accessToken,
      user: {
        id: userId,
        email,
        role,
        displayName,
      },
    };
  }
}
