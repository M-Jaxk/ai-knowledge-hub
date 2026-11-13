import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AccessTokenGuard } from './access-token.guard';
import { AuthService } from './auth.service';
import { CurrentUser } from './current-user.decorator';
import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { AuthenticatedUser } from './auth.types';

const REFRESH_COOKIE = 'aihub_refresh';
const REFRESH_COOKIE_PATH = '/api/v1/auth';
const DEFAULT_REFRESH_TTL_DAYS = 30;

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('register')
  @ApiOperation({ summary: 'Register a user and create their organization' })
  @ApiOkResponse({ description: 'Account created; first user is organization admin' })
  async register(@Body() input: RegisterDto, @Res({ passthrough: true }) response: Response) {
    const session = await this.auth.register(input);
    this.setRefreshCookie(response, session.refreshToken);
    return session.auth;
  }

  @Post('accept-invitation')
  @ApiOperation({ summary: 'Accept a single-use organization invitation and create an account' })
  async acceptInvitation(@Body() input: AcceptInvitationDto, @Res({ passthrough: true }) response: Response) {
    const session = await this.auth.acceptInvitation(input);
    this.setRefreshCookie(response, session.refreshToken);
    return session.auth;
  }

  @Post('login')
  @ApiOperation({ summary: 'Authenticate using email and password' })
  async login(@Body() input: LoginDto, @Res({ passthrough: true }) response: Response) {
    const session = await this.auth.login(input);
    this.setRefreshCookie(response, session.refreshToken);
    return session.auth;
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Rotate the refresh token and issue a new access token' })
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const refreshToken = this.getRefreshCookie(request);
    if (!refreshToken) throw new UnauthorizedException();
    const session = await this.auth.refresh(refreshToken);
    this.setRefreshCookie(response, session.refreshToken);
    return session.auth;
  }

  @Post('logout')
  @ApiOperation({ summary: 'Revoke the current refresh token' })
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(this.getRefreshCookie(request));
    response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
    return { success: true };
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return the authenticated user and active organization' })
  @UseGuards(AccessTokenGuard)
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.current(user);
  }

  private getRefreshCookie(request: Request): string | undefined {
    const pair = request.headers.cookie?.split(';').map((part) => part.trim())
      .find((part) => part.startsWith(`${REFRESH_COOKIE}=`));
    return pair?.slice(REFRESH_COOKIE.length + 1);
  }

  private setRefreshCookie(response: Response, refreshToken: string): void {
    response.cookie(REFRESH_COOKIE, refreshToken, {
      ...this.cookieOptions(),
      maxAge: this.refreshCookieMaxAge(),
    });
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: this.config.get<string>('NODE_ENV') === 'production',
      sameSite: 'lax' as const,
      path: REFRESH_COOKIE_PATH,
    };
  }

  private refreshCookieMaxAge(): number {
    const days = this.config.get<number>('JWT_REFRESH_TTL_DAYS', DEFAULT_REFRESH_TTL_DAYS);
    return days * 24 * 60 * 60 * 1000;
  }
}
