import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { FirstAdminController } from './first-admin.controller';
import { FirstAdminService } from './first-admin.service';
import { UsersModule } from '../users/users.module';
import { SecurityModule } from '../security/security.module';

@Module({
  imports: [
    UsersModule,
    SecurityModule,
    JwtModule.register({
      global: true,
      secret: process.env.JWT_SECRET,
      signOptions: { expiresIn: '12h' },
    }),
  ],
  providers: [AuthService, FirstAdminService],
  controllers: [AuthController, FirstAdminController],
  exports: [AuthService],
})
export class AuthModule {}
